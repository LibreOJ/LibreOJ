import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const native = require("../../build/Release/builtin_checkers.node");

const runChecker = (outputFile, answerFile, checker) =>
  new Promise((resolve, reject) => {
    native.runBuiltinChecker(outputFile, answerFile, checker, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });

const workingDirectory = await mkdtemp(join(tmpdir(), "libreoj-builtin-checker-"));

try {
  const outputFile = join(workingDirectory, "output.txt");
  const answerFile = join(workingDirectory, "answer.txt");
  const secretFile = join(workingDirectory, "secret.txt");
  const symlinkOutputFile = join(workingDirectory, "symlink-output.txt");
  const symlinkAnswerFile = join(workingDirectory, "symlink-answer.txt");
  const fifoOutputFile = join(workingDirectory, "fifo-output");

  await Promise.all([
    writeFile(outputFile, "1 2 3\n"),
    writeFile(answerFile, "1 2 3\n"),
    writeFile(secretFile, "TOP_SECRET_HOST_CONTENT\n")
  ]);
  await symlink(secretFile, symlinkOutputFile);
  await symlink(secretFile, symlinkAnswerFile);
  execFileSync("mkfifo", [fifoOutputFile]);

  const okMessage = await runChecker(outputFile, answerFile, { type: "integers" });
  assert.equal(okMessage, 'ok 3 number(s): "1 2 3"\n');

  const binaryOkMessage = await runChecker(outputFile, answerFile, { type: "binary" });
  assert.equal(binaryOkMessage, "ok 6 byte(s)\n");

  const symlinkOutputMessage = await runChecker(symlinkOutputFile, answerFile, { type: "lines", caseSensitive: true });
  assert.match(symlinkOutputMessage, /^FAIL /);
  assert(!symlinkOutputMessage.includes("TOP_SECRET_HOST_CONTENT"));

  const symlinkBinaryMessage = await runChecker(symlinkOutputFile, answerFile, { type: "binary" });
  assert.match(symlinkBinaryMessage, /^FAIL /);
  assert(!symlinkBinaryMessage.includes("TOP_SECRET_HOST_CONTENT"));

  const symlinkAnswerMessage = await runChecker(outputFile, symlinkAnswerFile, { type: "lines", caseSensitive: true });
  assert.match(symlinkAnswerMessage, /^FAIL /);
  assert(!symlinkAnswerMessage.includes("TOP_SECRET_HOST_CONTENT"));

  const fifoOutputMessage = await runChecker(fifoOutputFile, answerFile, { type: "lines", caseSensitive: true });
  assert.match(fifoOutputMessage, /^FAIL /);
} finally {
  await rm(workingDirectory, { recursive: true, force: true });
}
