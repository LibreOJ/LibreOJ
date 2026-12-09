import { SandboxStatus } from "simple-sandbox";

import { safelyJoinPath } from "../../utils";
import { prependOmittableString, readFileOmitted } from "../../omittableString";
import { createHostIoWriteFd } from "../../safeFs";

import { CustomChecker } from ".";

enum QduOjCheckerReturnCode {
  AC = 0,
  WA = 1,
  ERROR = 255
}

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
    const messageFilePath = safelyJoinPath(ioDirectory, "stderr");
    const stderrFd = await createHostIoWriteFd(messageFilePath, disposer);
    let sandboxResult;
    try {
      sandboxResult = await runSandboxForCustomChecker(inputFile.inside, null, stderrFd, [
        inputFile.inside,
        outputFile.inside
      ]);
    } finally {
      stderrFd.close();
    }

    if (sandboxResult.status !== SandboxStatus.OK) {
      return `Custom checker encountered a ${SandboxStatus[sandboxResult.status]}`;
    }

    const MESSAGE_LENGTH_LIMIT = 256;
    const message = await readFileOmitted(messageFilePath, MESSAGE_LENGTH_LIMIT);
    const friendlyMessage = message || "(empty)";

    if (!(sandboxResult.code in QduOjCheckerReturnCode)) {
      return prependOmittableString(
        `QDUOJ checker exited with an unrecognized return code: ${sandboxResult.code}.\n\n`,
        friendlyMessage,
        true
      );
    } else if (sandboxResult.code === QduOjCheckerReturnCode.ERROR) {
      return prependOmittableString(`QDUOJ checker exited with error.\n\n`, friendlyMessage, true);
    }

    return {
      score: sandboxResult.code === QduOjCheckerReturnCode.AC ? 100 : 0,
      checkerMessage: message
    };
  }
};
