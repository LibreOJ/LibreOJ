import fs from "fs";

import { v4 as uuid } from "uuid";
import { SandboxResult, SandboxStatus } from "simple-sandbox";

import { JudgeInfoCommunication, TestcaseConfig } from "./judgeInfo";

import { SubmissionTask, SubmissionStatus, ProblemSample } from "..";
import { compile, CompileResult, CompileResultSuccess } from "../../../compile";
import {
  startSandbox,
  SANDBOX_INSIDE_PATH_BINARY,
  SANDBOX_INSIDE_PATH_WORKING,
  CpuAffinityStrategy
} from "../../../sandbox";
import getLanguage from "../../../languages";
import { serverSideConfig } from "../../../config";
import { safelyJoinPath, MappedPath, merge } from "../../../utils";
import {
  readFileOmitted,
  stringToOmited,
  OmittableString,
  prependOmittableString,
  isOmittableString
} from "../../../omittableString";
import { getFile } from "../../../file";
import { ConfigurationError } from "../../../error";
import { createPipe, Disposer, FileDescriptor, Pipe } from "../../../posixUtils";
import { parseTestlibMessage } from "../../../checkers";
import * as fsNative from "../../../fsNative";

import { runCommonTask, getExtraSourceFiles } from "../common";

export * from "./judgeInfo";

export enum TestcaseStatusCommunication {
  RuntimeError = "RuntimeError",
  TimeLimitExceeded = "TimeLimitExceeded",
  MemoryLimitExceeded = "MemoryLimitExceeded",
  OutputLimitExceeded = "OutputLimitExceeded",

  PartiallyCorrect = "PartiallyCorrect",
  WrongAnswer = "WrongAnswer",
  Accepted = "Accepted",

  JudgementFailed = "JudgementFailed"
}

export interface TestcaseProcessResultCommunication {
  target: string;
  status: string;
  code?: number;
  time?: number;
  memory?: number;
  userError?: OmittableString;
}

export interface TestcaseResultCommunication {
  testcaseInfo: {
    timeLimit: number;
    memoryLimit: number;
    inputFile: string;
    outputFile?: string;
  };
  status: TestcaseStatusCommunication;
  score: number;
  time?: number;
  memory?: number;
  input?: OmittableString;
  userError?: OmittableString;
  interactorMessage?: OmittableString;
  systemMessage?: OmittableString;
  processResults?: TestcaseProcessResultCommunication[];
}

export interface SubmissionContentCommunication {
  language: string;
  codes: Record<string, string>;
  compileAndRunOptions: unknown;
  skipSamples?: boolean;
}

export type ExtraParametersCommunication = [Record<string, CompileResultSuccess>, CompileResultSuccess];

function formatOmittableToPlainText(value: OmittableString): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  return `${value.data}\n... (${value.omittedLength} bytes omitted)`;
}

function combineLabeledMessages(
  entries: [label: string, message: OmittableString][],
  maxLength: number
): OmittableString {
  const nonEmpty = entries.filter(([, message]) => message && (typeof message !== "string" || message.length > 0));
  if (nonEmpty.length === 0) return "";
  if (nonEmpty.length === 1 && entries.length === 1) return nonEmpty[0][1];
  const combined = nonEmpty
    .map(([label, message]) => `[${label}]\n${formatOmittableToPlainText(message)}`)
    .join("\n\n");
  return stringToOmited(combined, maxLength);
}

async function runTestcase(
  task: SubmissionTask<
    JudgeInfoCommunication,
    SubmissionContentCommunication,
    TestcaseResultCommunication,
    ExtraParametersCommunication
  >,
  judgeInfo: JudgeInfoCommunication,
  sampleId: number,
  sample: ProblemSample,
  subtaskIndex: number,
  testcaseIndex: number,
  testcase: TestcaseConfig,
  extraParameters: ExtraParametersCommunication,
  taskWorkingDirectory: string,
  disposer: Disposer
): Promise<TestcaseResultCommunication> {
  const [targetCompileResults, managerCompileResult] = extraParameters;

  const isSample = sampleId != null;
  const timeLimit = isSample ? judgeInfo.timeLimit : testcase.timeLimit;
  const memoryLimit = isSample ? judgeInfo.memoryLimit : testcase.memoryLimit;
  const { mode, processes } = judgeInfo.communication;
  const timeAccounting = judgeInfo.communication.timeAccounting || "sum";
  const processCount = processes.length;

  const result: TestcaseResultCommunication = {
    testcaseInfo: {
      timeLimit,
      memoryLimit,
      inputFile: isSample ? null : testcase.inputFile,
      outputFile: isSample ? null : testcase.outputFile
    },
    status: null,
    score: 0
  };

  const managerBinaryDirectory: MappedPath = {
    outside: managerCompileResult.binaryDirectory,
    inside: SANDBOX_INSIDE_PATH_BINARY
  };
  const managerWorkingDirectory: MappedPath = {
    outside: safelyJoinPath(taskWorkingDirectory, "manager-working"),
    inside: SANDBOX_INSIDE_PATH_WORKING
  };
  const managerTempDirectoryOutside = safelyJoinPath(taskWorkingDirectory, "manager-temp");

  const userWorkingDirectories: MappedPath[] = [];
  const userTempDirectoriesOutside: string[] = [];
  for (let i = 0; i < processCount; i++) {
    userWorkingDirectories.push({
      outside: safelyJoinPath(taskWorkingDirectory, `user-working-${i}`),
      inside: SANDBOX_INSIDE_PATH_WORKING
    });
    userTempDirectoriesOutside.push(safelyJoinPath(taskWorkingDirectory, `user-temp-${i}`));
  }

  await Promise.all([
    fsNative.ensureDir(managerWorkingDirectory.outside),
    fsNative.ensureDir(managerTempDirectoryOutside),
    ...userWorkingDirectories.map(dir => fsNative.ensureDir(dir.outside)),
    ...userTempDirectoriesOutside.map(dir => fsNative.ensureDir(dir))
  ]);

  const inputFile = safelyJoinPath(managerWorkingDirectory, uuid());
  if (isSample) await fs.promises.writeFile(inputFile.outside, sample.inputData);
  else await fsNative.copy(getFile(task.extraInfo.testData[testcase.inputFile]), inputFile.outside);

  let outputFile: MappedPath = null;
  if (isSample && sample.outputData) {
    outputFile = safelyJoinPath(managerWorkingDirectory, uuid());
    await fs.promises.writeFile(outputFile.outside, sample.outputData);
  } else if (!isSample && testcase.outputFile) {
    outputFile = safelyJoinPath(managerWorkingDirectory, uuid());
    await fsNative.copy(getFile(task.extraInfo.testData[testcase.outputFile]), outputFile.outside);
  }

  const managerStderrFile = safelyJoinPath(managerWorkingDirectory, uuid());
  const userStderrFiles = userWorkingDirectories.map(dir => safelyJoinPath(dir, uuid()));

  const userLanguageConfig = getLanguage(task.extraInfo.submissionContent.language);
  const managerLanguageConfig = getLanguage(judgeInfo.manager.language);

  const pipesManagerToUser: Pipe[] = [];
  const pipesUserToManager: Pipe[] = [];
  for (let i = 0; i < processCount; i++) {
    pipesManagerToUser.push(createPipe(disposer));
    pipesUserToManager.push(createPipe(disposer));
  }

  // Process 0 is wired via dup2 to Manager's stdin (0) and stdout (1), so keep its original FDs O_CLOEXEC
  // (closing fd 1 in Manager will then cleanly send EOF to Process 0 with no duplicate FD left open).
  // Processes 1..K-1 are passed as inherited FDs via preservedFileDescriptors and announced in environment variables.
  const managerPreservedFds: FileDescriptor[] = [];
  const toUserFds: string[] = ["1"];
  const fromUserFds: string[] = ["0"];
  const managerEnv: Record<string, string> = {
    COMM_MODE: mode,
    COMM_TIME_ACCOUNTING: timeAccounting,
    COMM_PROCESS_COUNT: String(processCount),
    COMM_INPUT_FILE: inputFile.inside,
    COMM_TO_USER_FD_0: "1",
    COMM_FROM_USER_FD_0: "0"
  };
  if (outputFile) {
    managerEnv.COMM_ANSWER_FILE = outputFile.inside;
  }
  for (let i = 1; i < processCount; i++) {
    managerPreservedFds.push(pipesUserToManager[i].read, pipesManagerToUser[i].write);
    const toFd = String(pipesManagerToUser[i].write.fd);
    const fromFd = String(pipesUserToManager[i].read.fd);
    toUserFds.push(toFd);
    fromUserFds.push(fromFd);
    managerEnv[`COMM_TO_USER_FD_${i}`] = toFd;
    managerEnv[`COMM_FROM_USER_FD_${i}`] = fromFd;
  }
  managerEnv.COMM_TO_USER_FDS = toUserFds.join(",");
  managerEnv.COMM_FROM_USER_FDS = fromUserFds.join(",");

  const defaultManagerTimeLimit =
    mode === "sequential" && timeAccounting === "max" ? timeLimit * processCount : timeLimit;
  const managerTimeLimit = Math.max(defaultManagerTimeLimit, judgeInfo.manager.timeLimit || defaultManagerTimeLimit);
  const managerMemoryLimit = judgeInfo.manager.memoryLimit || judgeInfo.memoryLimit;
  const managerParameters = outputFile
    ? [inputFile.inside, "/dev/null", outputFile.inside]
    : [inputFile.inside, "/dev/null"];

  const managerRunConfig = managerLanguageConfig.run({
    binaryDirectoryInside: managerBinaryDirectory.inside,
    workingDirectoryInside: managerWorkingDirectory.inside,
    compileAndRunOptions: judgeInfo.manager.compileAndRunOptions,
    time: managerTimeLimit,
    memory: managerMemoryLimit,
    stdinFile: pipesUserToManager[0].read,
    stdoutFile: pipesManagerToUser[0].write,
    stderrFile: managerStderrFile.inside,
    parameters: managerParameters,
    compileResultExtraInfo: managerCompileResult.extraInfo
  });

  const managerSandbox = await startSandbox(task.taskId, {
    ...managerRunConfig,
    time: managerTimeLimit,
    memory: managerMemoryLimit * 1024 * 1024,
    workingDirectory: managerWorkingDirectory.inside,
    tempDirectoryOutside: managerTempDirectoryOutside,
    extraMounts: [
      {
        mappedPath: managerBinaryDirectory,
        readOnly: true
      },
      {
        mappedPath: managerWorkingDirectory,
        readOnly: false
      }
    ],
    preservedFileDescriptors: managerPreservedFds,
    environments: merge(managerRunConfig.environments, managerEnv),
    cpuAffinity: CpuAffinityStrategy.Interactor
  });

  // Close host copies of Manager's pipe ends immediately so User sandboxes observe clean EOF/SIGPIPE if Manager exits early.
  for (let i = 0; i < processCount; i++) {
    pipesManagerToUser[i].write.close();
    pipesUserToManager[i].read.close();
  }

  const startUserProcess = async (index: number, effectiveTimeLimit: number) => {
    const proc = processes[index];
    const compileResult = targetCompileResults[proc.target];
    const userBinaryDirectory: MappedPath = {
      outside: compileResult.binaryDirectory,
      inside: SANDBOX_INSIDE_PATH_BINARY
    };
    const userRunConfig = userLanguageConfig.run({
      binaryDirectoryInside: userBinaryDirectory.inside,
      workingDirectoryInside: userWorkingDirectories[index].inside,
      compileAndRunOptions: task.extraInfo.submissionContent.compileAndRunOptions,
      time: effectiveTimeLimit,
      memory: memoryLimit,
      stdinFile: pipesManagerToUser[index].read,
      stdoutFile: pipesUserToManager[index].write,
      stderrFile: userStderrFiles[index].inside,
      parameters: [],
      compileResultExtraInfo: compileResult.extraInfo
    });
    const sandbox = await startSandbox(task.taskId, {
      ...userRunConfig,
      time: effectiveTimeLimit,
      memory: memoryLimit * 1024 * 1024,
      workingDirectory: userWorkingDirectories[index].inside,
      tempDirectoryOutside: userTempDirectoriesOutside[index],
      extraMounts: [
        {
          mappedPath: userBinaryDirectory,
          readOnly: true
        },
        {
          mappedPath: userWorkingDirectories[index],
          readOnly: false
        }
      ],
      preservedFileDescriptors: [],
      cpuAffinity: CpuAffinityStrategy.UserProgram
    });

    // Close host copies of User i's pipe ends immediately so Manager receives clean EOF as soon as User i exits.
    pipesManagerToUser[index].read.close();
    pipesUserToManager[index].write.close();

    return sandbox;
  };

  let managerSandboxResult: SandboxResult;
  const userSandboxResults: (SandboxResult | null)[] = new Array(processCount).fill(null);

  if (mode === "parallel") {
    const userSandboxes = [];
    try {
      for (let i = 0; i < processCount; i++) {
        // eslint-disable-next-line no-await-in-loop
        userSandboxes.push(await startUserProcess(i, timeLimit));
      }
      managerSandboxResult = await managerSandbox.waitForStop();
    } finally {
      userSandboxes.forEach(s => s.stop());
    }
    const results = await Promise.all(userSandboxes.map(s => s.waitForStop()));
    results.forEach((res, i) => {
      userSandboxResults[i] = res;
    });
  } else {
    // Sequential mode: Manager runs throughout while User processes execute one by one in fresh sandboxes.
    let managerExited = false;
    let activeUserSandbox: Awaited<ReturnType<typeof startUserProcess>> = null;
    const managerWaitPromise = managerSandbox.waitForStop().then(res => {
      managerExited = true;
      if (activeUserSandbox) activeUserSandbox.stop();
      return res;
    });

    let usedCpuMs = 0;
    let stopRemaining = false;
    for (let i = 0; i < processCount; i++) {
      if (managerExited || stopRemaining) {
        pipesManagerToUser[i].read.close();
        pipesUserToManager[i].write.close();
        continue;
      }

      if (timeAccounting === "sum" && usedCpuMs >= timeLimit) {
        pipesManagerToUser[i].read.close();
        pipesUserToManager[i].write.close();
        stopRemaining = true;
        managerSandbox.stop();
        continue;
      }

      const remainingTimeLimit = timeAccounting === "sum" ? Math.max(1, Math.ceil(timeLimit - usedCpuMs)) : timeLimit;

      // eslint-disable-next-line no-await-in-loop
      const userSandbox = await startUserProcess(i, remainingTimeLimit);
      activeUserSandbox = userSandbox;
      if (managerExited) userSandbox.stop();

      // eslint-disable-next-line no-await-in-loop
      const userRes = await userSandbox.waitForStop();
      activeUserSandbox = null;
      userSandboxResults[i] = userRes;
      usedCpuMs += userRes.time / 1e6;

      if (
        userRes.status === SandboxStatus.TimeLimitExceeded ||
        userRes.status === SandboxStatus.MemoryLimitExceeded ||
        userRes.status === SandboxStatus.OutputLimitExceeded ||
        userRes.status === SandboxStatus.RuntimeError ||
        userRes.status === SandboxStatus.Unknown
      ) {
        stopRemaining = true;
        managerSandbox.stop();
      }
    }

    managerSandboxResult = await managerWaitPromise;
  }

  const MESSAGE_LENGTH_LIMIT = 256;
  const managerMessage = await readFileOmitted(managerStderrFile.outside, MESSAGE_LENGTH_LIMIT);
  const perProcessErrors = await Promise.all(
    userStderrFiles.map(file => readFileOmitted(file.outside, serverSideConfig.limit.stderrDisplay))
  );

  const executedResults = userSandboxResults.filter((r): r is SandboxResult => r != null);
  const totalTimeMs =
    timeAccounting === "max"
      ? executedResults.reduce((max, r) => Math.max(max, r.time / 1e6), 0)
      : executedResults.reduce((sum, r) => sum + r.time / 1e6, 0);
  const peakMemoryKiB = executedResults.reduce((max, r) => Math.max(max, r.memory / 1024), 0);

  const unknownResult = executedResults.find(r => r.status === SandboxStatus.Unknown);
  if (unknownResult) throw new Error(`Corrupt sandbox result: ${JSON.stringify(unknownResult)}`);

  const hasUserTle =
    executedResults.some(r => r.status === SandboxStatus.TimeLimitExceeded) ||
    (timeAccounting === "sum" && totalTimeMs > timeLimit);
  const hasUserOle = executedResults.some(r => r.status === SandboxStatus.OutputLimitExceeded);
  const hasUserMle = executedResults.some(r => r.status === SandboxStatus.MemoryLimitExceeded);
  const reIndex = userSandboxResults.findIndex(r => r && r.status === SandboxStatus.RuntimeError);

  if (hasUserTle || managerSandboxResult.status === SandboxStatus.TimeLimitExceeded) {
    result.status = TestcaseStatusCommunication.TimeLimitExceeded;
  } else if (hasUserOle) {
    result.status = TestcaseStatusCommunication.OutputLimitExceeded;
  } else if (hasUserMle) {
    result.status = TestcaseStatusCommunication.MemoryLimitExceeded;
  } else if (reIndex !== -1) {
    result.status = TestcaseStatusCommunication.RuntimeError;
    result.systemMessage = `Process #${reIndex + 1} (${processes[reIndex].target}) exit code: ${
      userSandboxResults[reIndex].code
    }`;
  } else if (managerSandboxResult.status !== SandboxStatus.OK) {
    result.status = TestcaseStatusCommunication.JudgementFailed;
    result.systemMessage = `Manager encountered a ${SandboxStatus[managerSandboxResult.status]}`;
    result.interactorMessage = managerMessage;
  }

  result.input = isSample
    ? stringToOmited(sample.inputData, serverSideConfig.limit.dataDisplay)
    : await readFileOmitted(getFile(task.extraInfo.testData[testcase.inputFile]), serverSideConfig.limit.dataDisplay);
  result.userError = combineLabeledMessages(
    processes.map((proc, i) => [`#${i + 1} ${proc.target}`, perProcessErrors[i]]),
    serverSideConfig.limit.stderrDisplay
  );
  result.time = totalTimeMs;
  result.memory = peakMemoryKiB;
  result.processResults = processes.map((proc, i) => {
    const res = userSandboxResults[i];
    return {
      target: proc.target,
      status: res ? SandboxStatus[res.status] : "Skipped",
      code: res?.code,
      time: res ? res.time / 1e6 : undefined,
      memory: res ? res.memory / 1024 : undefined,
      userError: perProcessErrors[i] || undefined
    };
  });

  if (!result.status) {
    const managerResult = parseTestlibMessage(managerMessage);
    if (isOmittableString(managerResult)) {
      result.status = TestcaseStatusCommunication.JudgementFailed;
      result.score = 0;
      result.systemMessage = managerResult;
    } else {
      if (managerResult.score == null) result.status = TestcaseStatusCommunication.JudgementFailed;
      result.interactorMessage = managerResult.checkerMessage;
      result.score = managerResult.score || 0;
    }

    if (result.status !== TestcaseStatusCommunication.JudgementFailed) {
      if (result.score === 100) {
        result.status = TestcaseStatusCommunication.Accepted;
      } else if (result.score === 0) {
        result.status = TestcaseStatusCommunication.WrongAnswer;
      } else {
        result.status = TestcaseStatusCommunication.PartiallyCorrect;
      }
    }
  } else {
    result.score = 0;
  }

  return result;
}

export async function runTask(
  task: SubmissionTask<
    JudgeInfoCommunication,
    SubmissionContentCommunication,
    TestcaseResultCommunication,
    ExtraParametersCommunication
  >
) {
  const { judgeInfo, submissionContent } = task.extraInfo;

  task.events.compiling();

  const managerCompileResult = await compile({
    language: judgeInfo.manager.language,
    code: await fs.promises.readFile(getFile(task.extraInfo.testData[judgeInfo.manager.filename]), "utf-8"),
    compileAndRunOptions: judgeInfo.manager.compileAndRunOptions
  });

  if (!(managerCompileResult instanceof CompileResultSuccess)) {
    throw new ConfigurationError(
      prependOmittableString("Failed to compile manager:\n\n", managerCompileResult.message, true)
    );
  }

  const targetCompileSuccessMap: Record<string, CompileResultSuccess> = {};
  const compileMessages: [string, OmittableString][] = [];
  let allSucceeded = true;

  try {
    for (const target of judgeInfo.targets) {
      const code = submissionContent.codes?.[target.id] ?? "";
      // eslint-disable-next-line no-await-in-loop
      const compileResult: CompileResult = await compile({
        language: submissionContent.language,
        code,
        compileAndRunOptions: submissionContent.compileAndRunOptions,
        extraSourceFiles: getExtraSourceFiles(target, task.extraInfo.testData, submissionContent.language)
      });
      compileMessages.push([target.name || target.id, compileResult.message]);
      if (compileResult instanceof CompileResultSuccess) {
        targetCompileSuccessMap[target.id] = compileResult;
      } else {
        allSucceeded = false;
      }
    }

    const combinedCompileMessage = combineLabeledMessages(compileMessages, serverSideConfig.limit.compilerMessage);
    task.events.compiled({
      success: allSucceeded,
      message: combinedCompileMessage
    });

    if (!allSucceeded) {
      task.events.finished(SubmissionStatus.CompilationError, 0);
      return;
    }

    await runCommonTask({
      task,
      extraParameters: [targetCompileSuccessMap, managerCompileResult],
      onTestcase: runTestcase
    });
  } finally {
    await Promise.all(Object.values(targetCompileSuccessMap).map(res => res.dereference()));
    await managerCompileResult.dereference();
  }
}
