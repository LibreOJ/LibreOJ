import { SandboxStatus } from "simple-sandbox";

import { safelyJoinPath, readFileLimited } from "../../utils";
import { readFileOmitted } from "../../omittableString";
import * as fsNative from "../../fsNative";
import { createHostIoWriteFd, writeHostFileExclusive } from "../../safeFs";

import { CustomChecker } from ".";

export const checker: CustomChecker = {
  async runChecker(
    checkerConfig,
    inputFile,
    outputFile,
    answerFile,
    code,
    workingDirectory,
    ioDirectory,
    disposer,
    runSandboxForCustomChecker
  ) {
    const stdoutFilePath = safelyJoinPath(ioDirectory, "stdout");
    const stderrFilePath = safelyJoinPath(ioDirectory, "stderr");

    await Promise.all([
      fsNative.copy(outputFile.outside, safelyJoinPath(workingDirectory.outside, "user_out")),
      fsNative.copy(inputFile.outside, safelyJoinPath(workingDirectory.outside, "input")),
      fsNative.copy(answerFile.outside, safelyJoinPath(workingDirectory.outside, "answer")),
      writeHostFileExclusive(safelyJoinPath(workingDirectory.outside, "code"), code || "", 0o644)
    ]);

    const stdoutFd = await createHostIoWriteFd(stdoutFilePath, disposer);
    const stderrFd = await createHostIoWriteFd(stderrFilePath, disposer);
    let sandboxResult;
    try {
      sandboxResult = await runSandboxForCustomChecker(null, stdoutFd, stderrFd);
    } finally {
      stdoutFd.close();
      stderrFd.close();
    }

    if (sandboxResult.status !== SandboxStatus.OK) {
      return `Custom checker encountered a ${SandboxStatus[sandboxResult.status]}`;
    }

    const SCORE_LENGTH_LIMIT = 10;
    const scoreText = await readFileLimited(stdoutFilePath, SCORE_LENGTH_LIMIT);
    if (!scoreText) return "Legacy checker returned empty score";

    const score = parseInt(scoreText, 10);
    if (!(score >= 0 && score <= 100)) return `Legacy checker returned an invalid score: ${scoreText || "(empty)"}`;

    const MESSAGE_LENGTH_LIMIT = 256;
    const message = await readFileOmitted(stderrFilePath, MESSAGE_LENGTH_LIMIT);

    return {
      score,
      checkerMessage: message
    };
  }
};
