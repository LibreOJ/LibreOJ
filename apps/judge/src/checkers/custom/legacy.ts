import fs from "fs";

import { v4 as uuid } from "uuid";
import { SandboxStatus } from "simple-sandbox";

import { safelyJoinPath, readFileLimited } from "../../utils";
import { OmittableString, readFileOmitted } from "../../omittableString";
import { NonRegularFileError, writeHostFileExclusive } from "../../safeFs";

import { CustomChecker } from ".";

export const checker: CustomChecker = {
  async runChecker(
    checkerConfig,
    inputFile,
    outputFile,
    answerFile,
    code,
    workingDirectory,
    runSandboxForCustomChecker
  ) {
    const stdoutFile = safelyJoinPath(workingDirectory, uuid());
    const stderrFile = safelyJoinPath(workingDirectory, uuid());

    await Promise.all([
      fs.promises.rename(outputFile.outside, safelyJoinPath(workingDirectory.outside, "user_out")),
      fs.promises.rename(inputFile.outside, safelyJoinPath(workingDirectory.outside, "input")),
      fs.promises.rename(answerFile.outside, safelyJoinPath(workingDirectory.outside, "answer")),
      writeHostFileExclusive(safelyJoinPath(workingDirectory.outside, "code"), code || "", 0o644)
    ]);

    const sandboxResult = await runSandboxForCustomChecker(null, stdoutFile.inside, stderrFile.inside);

    if (sandboxResult.status !== SandboxStatus.OK) {
      return `Custom checker encountered a ${SandboxStatus[sandboxResult.status]}`;
    }

    const SCORE_LENGTH_LIMIT = 10;
    const MESSAGE_LENGTH_LIMIT = 256;
    let scoreText: string;
    let message: OmittableString;
    try {
      scoreText = await readFileLimited(stdoutFile.outside, SCORE_LENGTH_LIMIT);
      message = await readFileOmitted(stderrFile.outside, MESSAGE_LENGTH_LIMIT);
    } catch (e) {
      if (e instanceof NonRegularFileError) {
        return "Legacy checker produced a non-regular output file";
      }
      throw e;
    }

    if (!scoreText) return "Legacy checker returned empty score";

    const score = parseInt(scoreText, 10);
    if (!(score >= 0 && score <= 100)) return `Legacy checker returned an invalid score: ${scoreText || "(empty)"}`;

    return {
      score,
      checkerMessage: message
    };
  }
};
