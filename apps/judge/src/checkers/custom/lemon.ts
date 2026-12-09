import { v4 as uuid } from "uuid";
import { SandboxStatus } from "simple-sandbox";

import { safelyJoinPath, readFileLimited } from "../../utils";
import { readFileOmitted, OmittableString } from "../../omittableString";
import { NonRegularFileError } from "../../safeFs";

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
    const scoreFile = safelyJoinPath(workingDirectory, uuid());
    const messageFile = safelyJoinPath(workingDirectory, uuid());

    const sandboxResult = await runSandboxForCustomChecker(null, null, null, [
      inputFile.inside,
      outputFile.inside,
      answerFile.inside,
      "100",
      scoreFile.inside,
      messageFile.inside
    ]);

    if (sandboxResult.status !== SandboxStatus.OK) {
      return `Custom checker encountered a ${SandboxStatus[sandboxResult.status]}`;
    }

    const SCORE_LENGTH_LIMIT = 10;
    let scoreText: string;
    let message: OmittableString;
    try {
      scoreText = await readFileLimited(scoreFile.outside, SCORE_LENGTH_LIMIT);
      const MESSAGE_LENGTH_LIMIT = 256;
      message = await readFileOmitted(messageFile.outside, MESSAGE_LENGTH_LIMIT);
    } catch (e) {
      if (e instanceof NonRegularFileError) {
        return "Lemon checker produced a non-regular output file";
      }
      throw e;
    }

    if (!scoreText) return "Lemon checker returned empty score";

    const score = parseInt(scoreText, 10);
    if (!(score >= 0 && score <= 100)) return `Lemon checker returned an invalid score: ${scoreText || "(empty)"}`;

    return {
      score,
      checkerMessage: message
    };
  }
};
