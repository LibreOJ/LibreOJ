import { v4 as uuid } from "uuid";
import { SandboxResult } from "simple-sandbox";

import {
  CpuAffinityStrategy,
  runSandbox,
  SANDBOX_INSIDE_PATH_BINARY,
  SANDBOX_INSIDE_PATH_WORKING
} from "../../sandbox";
import { CompileResultSuccess } from "../../compile";
import getLanguage from "../../languages";
import { ConfigurationError } from "../../error";
import { MappedPath, safelyJoinPath, ensureDirectoryEmpty } from "../../utils";
import { OmittableString } from "../../omittableString";
import * as fsNative from "../../fsNative";
import { moveVerifiedRegularFile, writeHostFileExclusive } from "../../safeFs";

import { CheckerResult, CheckerTypeCustom } from "..";

export type CheckerFileSource = { data: string } | { filePath: string; move?: boolean };

export interface CustomChecker {
  /**
   * A function to validate the checker's config, e.g. a testlib checker could only be written in the cpp language.
   * @returns The error message, will trigger a ConfigurationError
   */
  validate?(checker: CheckerTypeCustom): string;

  runChecker(
    checker: CheckerTypeCustom,
    inputFile: MappedPath,
    outputFile: MappedPath,
    answerFile: MappedPath,
    code: string,
    workingDirectory: MappedPath,
    runSandboxForCustomChecker: (
      stdin: string,
      stdout: string,
      stderr: string,
      parameters?: string[]
    ) => Promise<SandboxResult>
  ): Promise<CheckerResult | OmittableString>;
}

/* eslint-disable @typescript-eslint/no-var-requires */
const customCheckerInterfaces: Record<string, CustomChecker> = {
  testlib: require("./testlib").checker,
  legacy: require("./legacy").checker,
  lemon: require("./lemon").checker,
  hustoj: require("./hustoj").checker,
  qduoj: require("./qduoj").checker,
  domjudge: require("./domjudge").checker
};
/* eslint-enable @typescript-eslint/no-var-requires */

/**
 * This is called BEFORE compiling the checker to detect some problems that will cause the
 * successfully compiled checker's not usable.
 *
 * e.g. a testlib checker could only be written in the cpp language.
 */
export function validateCustomChecker(checker: CheckerTypeCustom) {
  if (customCheckerInterfaces[checker.interface].validate) {
    const error = customCheckerInterfaces[checker.interface].validate(checker);
    if (error) throw new ConfigurationError(`Invalid custom checker config: ${error}`);
  }
}

async function materializeCheckerSource(source: CheckerFileSource, dstPath: string): Promise<void> {
  if ("data" in source) {
    await writeHostFileExclusive(dstPath, source.data, 0o644);
  } else if (source.move) {
    try {
      await moveVerifiedRegularFile(source.filePath, dstPath);
    } catch (e) {
      if (e.code !== "EXDEV") throw e;
      await fsNative.copy(source.filePath, dstPath);
    }
  } else {
    await fsNative.copy(source.filePath, dstPath);
  }
}

export async function runCustomChecker(
  taskId: string,
  checker: CheckerTypeCustom,
  timeLimit: number,
  memoryLimit: number,
  checkerCompileResult: CompileResultSuccess,
  inputSource: CheckerFileSource,
  outputSource: CheckerFileSource,
  answerSource: CheckerFileSource,
  code: string,
  taskWorkingDirectory: string
) {
  const workingDirectory: MappedPath = {
    outside: safelyJoinPath(taskWorkingDirectory, "checker-working"),
    inside: SANDBOX_INSIDE_PATH_WORKING
  };
  const tempDirectoryOutside = safelyJoinPath(taskWorkingDirectory, "checker-temp");

  await Promise.all([ensureDirectoryEmpty(workingDirectory.outside), ensureDirectoryEmpty(tempDirectoryOutside)]);

  const inputFile = safelyJoinPath(workingDirectory, uuid());
  const outputFile = safelyJoinPath(workingDirectory, uuid());
  const answerFile = safelyJoinPath(workingDirectory, uuid());

  await Promise.all([
    materializeCheckerSource(inputSource, inputFile.outside),
    materializeCheckerSource(outputSource, outputFile.outside),
    materializeCheckerSource(answerSource, answerFile.outside)
  ]);

  return await customCheckerInterfaces[checker.interface].runChecker(
    checker,
    inputFile,
    outputFile,
    answerFile,
    code,
    workingDirectory,
    async (stdin, stdout, stderr, parameters) =>
      await runSandbox(taskId, {
        ...getLanguage(checker.language).run({
          binaryDirectoryInside: SANDBOX_INSIDE_PATH_BINARY,
          workingDirectoryInside: workingDirectory.inside,
          compileAndRunOptions: checker.compileAndRunOptions,
          time: timeLimit,
          memory: memoryLimit,
          stdinFile: stdin,
          stdoutFile: stdout,
          stderrFile: stderr,
          parameters,
          compileResultExtraInfo: checkerCompileResult.extraInfo
        }),
        time: timeLimit,
        memory: memoryLimit * 1024 * 1024,
        workingDirectory: workingDirectory.inside,
        tempDirectoryOutside,
        extraMounts: [
          {
            mappedPath: {
              outside: checkerCompileResult.binaryDirectory,
              inside: SANDBOX_INSIDE_PATH_BINARY
            },
            readOnly: true
          },
          {
            mappedPath: workingDirectory,
            readOnly: false
          }
        ],
        cpuAffinity: CpuAffinityStrategy.Checker
      })
  );
}
