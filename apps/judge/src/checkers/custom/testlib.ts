import { SandboxStatus } from "simple-sandbox";

import { safelyJoinPath } from "../../utils";
import { readFileOmitted } from "../../omittableString";
import { createHostIoWriteFd } from "../../safeFs";

import { CustomChecker } from ".";
import { parseTestlibMessage } from "..";

export const checker: CustomChecker = {
  validate(checkerConfig) {
    if (checkerConfig.language !== "cpp") return "testlib checkers must be written in C++";
    return null;
  },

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
    const stderrFilePath = safelyJoinPath(ioDirectory, "stderr");
    const stderrFd = await createHostIoWriteFd(stderrFilePath, disposer);
    let sandboxResult;
    try {
      sandboxResult = await runSandboxForCustomChecker(null, null, stderrFd, [
        inputFile.inside,
        outputFile.inside,
        answerFile.inside
      ]);
    } finally {
      stderrFd.close();
    }

    if (sandboxResult.status !== SandboxStatus.OK) {
      return `Custom checker encountered a ${SandboxStatus[sandboxResult.status]}`;
    }

    const MESSAGE_LENGTH_LIMIT = 256;
    const message = await readFileOmitted(stderrFilePath, MESSAGE_LENGTH_LIMIT);

    return parseTestlibMessage(message);
  }
};
