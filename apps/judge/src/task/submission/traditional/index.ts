import fs from "fs";

import { v4 as uuid } from "uuid";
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
import {
  assertValidSingleFilename,
  getRegularFileSize,
  NonRegularFileError,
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
  const workingDirectory: MappedPath = {
    outside: safelyJoinPath(taskWorkingDirectory, "user-working"),
    inside: SANDBOX_INSIDE_PATH_WORKING
  };
  const tempDirectoryOutside = safelyJoinPath(taskWorkingDirectory, "user-temp");

  await Promise.all([fsNative.ensureDir(workingDirectory.outside), fsNative.ensureDir(tempDirectoryOutside)]);

  if (judgeInfo.fileIo) {
    assertValidSingleFilename(judgeInfo.fileIo.inputFilename, "fileIo.inputFilename");
    assertValidSingleFilename(judgeInfo.fileIo.outputFilename, "fileIo.outputFilename");
  }

  const inputFile = safelyJoinPath(workingDirectory, judgeInfo.fileIo ? judgeInfo.fileIo.inputFilename : uuid());
  if ("data" in inputSource) {
    await writeHostFileExclusive(inputFile.outside, inputSource.data, 0o644);
  } else {
    await fsNative.copy(inputSource.filePath, inputFile.outside);
  }
  const initialInputFileSize = (await getRegularFileSize(inputFile.outside)) ?? 0;

  const outputFile = safelyJoinPath(workingDirectory, judgeInfo.fileIo ? judgeInfo.fileIo.outputFilename : uuid());
  const stderrFile = safelyJoinPath(workingDirectory, uuid());

  const languageConfig = getLanguage(task.extraInfo.submissionContent.language);
  const sandboxResult = await runSandbox(task.taskId, {
    ...languageConfig.run({
      binaryDirectoryInside: binaryDirectory.inside,
      workingDirectoryInside: workingDirectory.inside,
      compileAndRunOptions: task.extraInfo.submissionContent.compileAndRunOptions,
      time: timeLimit,
      memory: memoryLimit,
      stdinFile: judgeInfo.fileIo ? null : inputFile.inside,
      stdoutFile: judgeInfo.fileIo ? null : outputFile.inside,
      stderrFile: stderrFile.inside,
      parameters: [],
      compileResultExtraInfo: compileResult.extraInfo
    }),
    time: timeLimit,
    memory: memoryLimit * 1024 * 1024,
    workingDirectory: workingDirectory.inside,
    tempDirectoryOutside,
    extraMounts: [
      {
        mappedPath: binaryDirectory,
        readOnly: true
      },
      {
        mappedPath: workingDirectory,
        readOnly: false
      }
    ],
    cpuAffinity: CpuAffinityStrategy.UserProgram
  });

  const workingDirectorySize = await fsNative.calcSize(workingDirectory.outside);
  const currentInputFileSize = (await getRegularFileSize(inputFile.outside)) ?? 0;
  const deductedInputSize = Math.min(currentInputFileSize, initialInputFileSize);
  const hasValidOutputFile = (await getRegularFileSize(outputFile.outside)) !== null;

  if (workingDirectorySize - deductedInputSize > serverSideConfig.limit.outputSize) {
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
  } else if (!hasValidOutputFile) {
    result.status = TestcaseStatusTraditional.FileError;
  }

  result.input = isSample
    ? stringToOmited(sample.inputData, serverSideConfig.limit.dataDisplay)
    : await readFileOmitted(getFile(task.extraInfo.testData[testcase.inputFile]), serverSideConfig.limit.dataDisplay);
  result.output = isSample
    ? stringToOmited(sample.outputData, serverSideConfig.limit.dataDisplay)
    : await readFileOmitted(getFile(task.extraInfo.testData[testcase.outputFile]), serverSideConfig.limit.dataDisplay);
  result.userOutput = await readFileOmitted(outputFile.outside, serverSideConfig.limit.dataDisplay).catch(e => {
    if (e instanceof NonRegularFileError) return "";
    throw e;
  });
  result.userError = await readFileOmitted(stderrFile.outside, serverSideConfig.limit.stderrDisplay).catch(e => {
    if (e instanceof NonRegularFileError) return "";
    throw e;
  });
  result.time = sandboxResult.time / 1e6;
  result.memory = sandboxResult.memory / 1024;

  // Finished running user's program, now run checker in its own isolated directories
  if (!result.status) {
    let checkerResult;
    if (judgeInfo.checker.type === "custom") {
      checkerResult = await runCustomChecker(
        task.taskId,
        judgeInfo.checker,
        judgeInfo.checker.timeLimit || judgeInfo.timeLimit,
        judgeInfo.checker.memoryLimit || judgeInfo.memoryLimit,
        customCheckerCompileResult,
        inputSource,
        { filePath: outputFile.outside, move: true },
        answerSource,
        task.extraInfo.submissionContent.code,
        taskWorkingDirectory
      );
    } else {
      let answerFilePath: string;
      if ("data" in answerSource) {
        answerFilePath = safelyJoinPath(taskWorkingDirectory, "sample-answer");
        await writeHostFileExclusive(answerFilePath, answerSource.data, 0o600);
      } else {
        answerFilePath = answerSource.filePath;
      }
      checkerResult = await runBuiltinChecker(outputFile.outside, answerFilePath, judgeInfo.checker);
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
