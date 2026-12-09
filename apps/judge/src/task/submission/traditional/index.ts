import fs from "fs";

import { SandboxStatus } from "simple-sandbox";

import { JudgeInfoTraditional, TestcaseConfig } from "./judgeInfo";

import { SubmissionTask, SubmissionStatus, ProblemSample } from "..";
import { compile, CompileResultSuccess } from "../../../compile";
import {
  CpuAffinityStrategy,
  runSandbox,
  SANDBOX_INSIDE_PATH_BINARY,
  SANDBOX_INSIDE_PATH_WORKING
} from "../../../sandbox";
import getLanguage from "../../../languages";
import { serverSideConfig } from "../../../config";
import { safelyJoinPath, MappedPath } from "../../../utils";
import {
  isOmittableString,
  OmittableString,
  prependOmittableString,
  readFileOmitted,
  stringToOmited
} from "../../../omittableString";
import { getFile } from "../../../file";
import { ConfigurationError } from "../../../error";
import { runBuiltinChecker } from "../../../checkers/builtin";
import { CheckerFileSource, runCustomChecker, validateCustomChecker } from "../../../checkers/custom";
import * as fsNative from "../../../fsNative";
import { Disposer } from "../../../posixUtils";
import {
  assertValidSingleFilename,
  createHostIoWriteFd,
  ensureHostIoDirectory,
  extractRegularFileFromSandbox,
  getRegularFileSize,
  openHostReadOnlyFd,
  writeHostFileExclusive
} from "../../../safeFs";

import { runCommonTask, getExtraSourceFiles } from "../common";

export * from "./judgeInfo";

// For subtasks and testcasese
export enum TestcaseStatusTraditional {
  FileError = "FileError",
  RuntimeError = "RuntimeError",
  TimeLimitExceeded = "TimeLimitExceeded",
  MemoryLimitExceeded = "MemoryLimitExceeded",
  OutputLimitExceeded = "OutputLimitExceeded",

  PartiallyCorrect = "PartiallyCorrect",
  WrongAnswer = "WrongAnswer",
  Accepted = "Accepted",

  JudgementFailed = "JudgementFailed"
}

export interface TestcaseResultTraditional {
  testcaseInfo: {
    timeLimit: number;
    memoryLimit: number;
    inputFile: string;
    outputFile: string;
  };
  status: TestcaseStatusTraditional;
  score: number;
  time?: number;
  memory?: number;
  input?: OmittableString;
  output?: OmittableString;
  userOutput?: OmittableString;
  userError?: OmittableString;
  checkerMessage?: OmittableString;
  systemMessage?: OmittableString;
}

export interface SubmissionContentTraditional {
  language: string;
  code: string;
  compileAndRunOptions: unknown;
  skipSamples?: boolean;
}

export type ExtraParametersTraditional = [CompileResultSuccess, CompileResultSuccess];

/**
 * Run a subtask testcase or sample testcase.
 *
 * @param sampleId If not null, it's a sample testcase.
 * @param subtaskIndex If not null, it's a subtask testcase.
 */
async function runTestcase(
  task: SubmissionTask<
    JudgeInfoTraditional,
    SubmissionContentTraditional,
    TestcaseResultTraditional,
    ExtraParametersTraditional
  >,
  judgeInfo: JudgeInfoTraditional,
  sampleId: number,
  sample: ProblemSample,
  subtaskIndex: number,
  testcaseIndex: number,
  testcase: TestcaseConfig,
  extraParameters: ExtraParametersTraditional,
  taskWorkingDirectory: string
): Promise<TestcaseResultTraditional> {
  const [compileResult, customCheckerCompileResult] = extraParameters;

  const isSample = sampleId != null;

  const timeLimit = isSample ? judgeInfo.timeLimit : testcase.timeLimit;
  const memoryLimit = isSample ? judgeInfo.memoryLimit : testcase.memoryLimit;

  const result: TestcaseResultTraditional = {
    testcaseInfo: {
      timeLimit,
      memoryLimit,
      inputFile: isSample ? null : testcase.inputFile,
      outputFile: isSample ? null : testcase.outputFile
    },
    status: null,
    score: 0
  };

  const inputSource: CheckerFileSource = isSample
    ? { data: sample.inputData }
    : { filePath: getFile(task.extraInfo.testData[testcase.inputFile]) };
  const answerSource: CheckerFileSource = isSample
    ? { data: sample.outputData }
    : { filePath: getFile(task.extraInfo.testData[testcase.outputFile]) };

  const binaryDirectory: MappedPath = {
    outside: compileResult.binaryDirectory,
    inside: SANDBOX_INSIDE_PATH_BINARY
  };
  const ioDirectory = safelyJoinPath(taskWorkingDirectory, "io");
  const userWorkingDirectory: MappedPath = {
    outside: safelyJoinPath(taskWorkingDirectory, "user-working"),
    inside: SANDBOX_INSIDE_PATH_WORKING
  };
  const userTempDirectoryOutside = safelyJoinPath(taskWorkingDirectory, "user-temp");

  await Promise.all([
    ensureHostIoDirectory(ioDirectory),
    fsNative.ensureDir(userWorkingDirectory.outside),
    fsNative.ensureDir(userTempDirectoryOutside)
  ]);

  const userStderrPath = safelyJoinPath(ioDirectory, "user-stderr");
  let userInputFileInSandbox: MappedPath = null;
  let userOutputFileInSandbox: MappedPath = null;
  let initialInputFileSize = 0;
  let ioInputPath: string = null;
  let ioStdoutPath: string = null;

  if (judgeInfo.fileIo) {
    assertValidSingleFilename(judgeInfo.fileIo.inputFilename, "fileIo.inputFilename");
    assertValidSingleFilename(judgeInfo.fileIo.outputFilename, "fileIo.outputFilename");

    userInputFileInSandbox = safelyJoinPath(userWorkingDirectory, judgeInfo.fileIo.inputFilename);
    userOutputFileInSandbox = safelyJoinPath(userWorkingDirectory, judgeInfo.fileIo.outputFilename);

    if ("data" in inputSource) {
      await writeHostFileExclusive(userInputFileInSandbox.outside, inputSource.data, 0o644);
    } else {
      await fsNative.copy(inputSource.filePath, userInputFileInSandbox.outside);
    }
    initialInputFileSize = (await getRegularFileSize(userInputFileInSandbox.outside)) ?? 0;
  } else {
    ioInputPath = safelyJoinPath(ioDirectory, "input");
    ioStdoutPath = safelyJoinPath(ioDirectory, "user-stdout");

    if ("data" in inputSource) {
      await writeHostFileExclusive(ioInputPath, inputSource.data, 0o444);
    } else {
      await fsNative.copy(inputSource.filePath, ioInputPath);
      await fs.promises.chmod(ioInputPath, 0o444);
    }
  }

  const languageConfig = getLanguage(task.extraInfo.submissionContent.language);
  const userIoDisposer = new Disposer();
  let sandboxResult;
  try {
    const userStderrFd = await createHostIoWriteFd(userStderrPath, userIoDisposer);
    const userStdinFd = judgeInfo.fileIo ? null : await openHostReadOnlyFd(ioInputPath, userIoDisposer);
    const userStdoutFd = judgeInfo.fileIo ? null : await createHostIoWriteFd(ioStdoutPath, userIoDisposer);

    sandboxResult = await runSandbox(task.taskId, {
      ...languageConfig.run({
        binaryDirectoryInside: binaryDirectory.inside,
        workingDirectoryInside: userWorkingDirectory.inside,
        compileAndRunOptions: task.extraInfo.submissionContent.compileAndRunOptions,
        time: timeLimit,
        memory: memoryLimit,
        stdinFile: userStdinFd,
        stdoutFile: userStdoutFd,
        stderrFile: userStderrFd,
        parameters: [],
        compileResultExtraInfo: compileResult.extraInfo
      }),
      time: timeLimit,
      memory: memoryLimit * 1024 * 1024,
      workingDirectory: userWorkingDirectory.inside,
      tempDirectoryOutside: userTempDirectoryOutside,
      extraMounts: [
        {
          mappedPath: binaryDirectory,
          readOnly: true
        },
        {
          mappedPath: userWorkingDirectory,
          readOnly: false
        }
      ],
      cpuAffinity: CpuAffinityStrategy.UserProgram
    });
  } finally {
    userIoDisposer.dispose();
  }

  const workingDirectorySize = await fsNative.calcSize(userWorkingDirectory.outside);
  const userStderrSize = (await getRegularFileSize(userStderrPath)) ?? 0;
  let totalOutputSize: number;
  if (judgeInfo.fileIo) {
    const currentInputFileSize = (await getRegularFileSize(userInputFileInSandbox.outside)) ?? 0;
    const deductedInputSize = Math.min(currentInputFileSize, initialInputFileSize);
    totalOutputSize = workingDirectorySize - deductedInputSize + userStderrSize;
  } else {
    const userStdoutSize = (await getRegularFileSize(ioStdoutPath)) ?? 0;
    totalOutputSize = workingDirectorySize + userStdoutSize + userStderrSize;
  }

  let verifiedUserOutputPath: string = null;
  if (judgeInfo.fileIo) {
    const extractedOutputPath = safelyJoinPath(ioDirectory, "user-output");
    if (await extractRegularFileFromSandbox(userOutputFileInSandbox.outside, extractedOutputPath)) {
      verifiedUserOutputPath = extractedOutputPath;
    }
  } else {
    verifiedUserOutputPath = ioStdoutPath;
  }

  if (totalOutputSize > serverSideConfig.limit.outputSize) {
    result.status = TestcaseStatusTraditional.OutputLimitExceeded;
  } else if (sandboxResult.status === SandboxStatus.TimeLimitExceeded) {
    result.status = TestcaseStatusTraditional.TimeLimitExceeded;
  } else if (sandboxResult.status === SandboxStatus.MemoryLimitExceeded) {
    result.status = TestcaseStatusTraditional.MemoryLimitExceeded;
  } else if (sandboxResult.status === SandboxStatus.RuntimeError) {
    result.status = TestcaseStatusTraditional.RuntimeError;
    result.systemMessage = `Exit code: ${sandboxResult.code}`;
  } else if (sandboxResult.status !== SandboxStatus.OK) {
    throw new Error(`Corrupt sandbox result: ${JSON.stringify(sandboxResult)}`);
  } else if (!verifiedUserOutputPath) {
    result.status = TestcaseStatusTraditional.FileError;
  }

  result.input = isSample
    ? stringToOmited(sample.inputData, serverSideConfig.limit.dataDisplay)
    : await readFileOmitted(getFile(task.extraInfo.testData[testcase.inputFile]), serverSideConfig.limit.dataDisplay);
  result.output = isSample
    ? stringToOmited(sample.outputData, serverSideConfig.limit.dataDisplay)
    : await readFileOmitted(getFile(task.extraInfo.testData[testcase.outputFile]), serverSideConfig.limit.dataDisplay);
  result.userOutput = verifiedUserOutputPath
    ? await readFileOmitted(verifiedUserOutputPath, serverSideConfig.limit.dataDisplay)
    : "";
  result.userError = await readFileOmitted(userStderrPath, serverSideConfig.limit.stderrDisplay);
  result.time = sandboxResult.time / 1e6;
  result.memory = sandboxResult.memory / 1024;

  // Finished running user's program, now run checker in its own isolated directories
  if (!result.status) {
    let checkerResult;
    if (judgeInfo.checker.type === "custom") {
      const checkerInputSource: CheckerFileSource = ioInputPath ? { filePath: ioInputPath, move: true } : inputSource;
      checkerResult = await runCustomChecker(
        task.taskId,
        judgeInfo.checker,
        judgeInfo.checker.timeLimit || judgeInfo.timeLimit,
        judgeInfo.checker.memoryLimit || judgeInfo.memoryLimit,
        customCheckerCompileResult,
        checkerInputSource,
        { filePath: verifiedUserOutputPath, move: true },
        answerSource,
        task.extraInfo.submissionContent.code,
        taskWorkingDirectory
      );
    } else {
      let answerFilePath: string;
      if ("data" in answerSource) {
        answerFilePath = safelyJoinPath(ioDirectory, "answer");
        await writeHostFileExclusive(answerFilePath, answerSource.data, 0o600);
      } else {
        answerFilePath = answerSource.filePath;
      }
      checkerResult = await runBuiltinChecker(verifiedUserOutputPath, answerFilePath, judgeInfo.checker);
    }

    // Return string means checker error
    if (isOmittableString(checkerResult)) {
      result.status = TestcaseStatusTraditional.JudgementFailed;
      result.score = 0;
      result.systemMessage = checkerResult;
    } else {
      if (checkerResult.score == null) result.status = TestcaseStatusTraditional.JudgementFailed;
      result.checkerMessage = checkerResult.checkerMessage;
      result.score = checkerResult.score || 0;
    }

    if (result.status !== TestcaseStatusTraditional.JudgementFailed) {
      if (result.score === 100) {
        result.status = TestcaseStatusTraditional.Accepted;
      } else if (result.score === 0) {
        result.status = TestcaseStatusTraditional.WrongAnswer;
      } else {
        result.status = TestcaseStatusTraditional.PartiallyCorrect;
      }
    }
  } else result.score = 0;

  return result;
}

export async function runTask(
  task: SubmissionTask<
    JudgeInfoTraditional,
    SubmissionContentTraditional,
    TestcaseResultTraditional,
    ExtraParametersTraditional
  >
) {
  const { judgeInfo } = task.extraInfo;

  task.events.compiling();

  let customCheckerCompileResult: CompileResultSuccess;
  if (judgeInfo.checker.type === "custom") {
    validateCustomChecker(judgeInfo.checker);

    const compileResult = await compile({
      language: judgeInfo.checker.language,
      code: await fs.promises.readFile(getFile(task.extraInfo.testData[judgeInfo.checker.filename]), "utf-8"),
      compileAndRunOptions: judgeInfo.checker.compileAndRunOptions
    });

    if (!(compileResult instanceof CompileResultSuccess)) {
      throw new ConfigurationError(
        prependOmittableString("Failed to compile custom checker:\n\n", compileResult.message, true)
      );
    }

    customCheckerCompileResult = compileResult;
  }

  const compileResult = await compile({
    language: task.extraInfo.submissionContent.language,
    code: task.extraInfo.submissionContent.code,
    compileAndRunOptions: task.extraInfo.submissionContent.compileAndRunOptions,
    extraSourceFiles: getExtraSourceFiles(judgeInfo, task.extraInfo.testData, task.extraInfo.submissionContent.language)
  });

  task.events.compiled({
    success: compileResult.success,
    message: compileResult.message
  });

  if (!(compileResult instanceof CompileResultSuccess)) {
    task.events.finished(SubmissionStatus.CompilationError, 0);
    if (customCheckerCompileResult) await customCheckerCompileResult.dereference();
    return;
  }

  try {
    await runCommonTask({
      task,
      extraParameters: [compileResult, customCheckerCompileResult],
      onTestcase: runTestcase
    });
  } finally {
    await compileResult.dereference();
    if (customCheckerCompileResult) await customCheckerCompileResult.dereference();
  }
}
