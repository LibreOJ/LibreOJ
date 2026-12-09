import fs from "fs";
import { tmpdir } from "os";

import winston from "winston";
import unzipper from "unzipper";

import { serverSideConfig } from "../../config";
import { safelyJoinPath, ensureDirectoryEmpty, download } from "../../utils";
import * as fsNative from "../../fsNative";

function isValidEntryFilename(filename: string): boolean {
  return (
    typeof filename === "string" &&
    filename.length > 0 &&
    filename !== "." &&
    filename !== ".." &&
    !filename.includes("/") &&
    !filename.includes("\0")
  );
}

export interface SubmissionFileInfo {
  uuid: string;
  url: string;
}

export interface SubmissionFileUnzipResult {
  path: string;
  status: Record<
    string,
    {
      path?: string;
      success?: boolean;
      sizeExceededLimit?: boolean;
    }
  >;
}

export class SubmissionFile {
  readonly path: string;

  readonly unzippedPath: string;

  private readonly downloadPromise: Promise<void>;

  constructor(fileInfo: SubmissionFileInfo) {
    // It's fine to use the uuid as filename since every submission has a different file uuid
    this.path = safelyJoinPath(tmpdir(), fileInfo.uuid);
    this.unzippedPath = safelyJoinPath(tmpdir(), `${fileInfo.uuid}_unzipped`);

    this.downloadPromise = download(fileInfo.url, this.path, "answer file");
  }

  async waitForDownload() {
    return await this.downloadPromise;
  }

  async unzip(wantedFiles: string[]) {
    await ensureDirectoryEmpty(this.unzippedPath);

    winston.verbose(`SubmissionFile.unzip: start unzipping file ${this.path}`);

    const wantedFileSet = new Set(wantedFiles.filter(isValidEntryFilename));
    const seenFiles = new Set<string>();
    const writeFilePromises: Promise<void>[] = [];
    const result: SubmissionFileUnzipResult = { path: this.unzippedPath, status: {} };
    const sizeLimit = serverSideConfig.limit.outputSize;

    // The unzipper library is poorly typed
    await fs
      .createReadStream(this.path)
      .pipe(unzipper.Parse())
      .on("entry", (entry: unzipper.Entry) => {
        if (entry.type === "File" && wantedFileSet.has(entry.path) && !seenFiles.has(entry.path)) {
          seenFiles.add(entry.path);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          if ((entry.vars as any).uncompressedSize <= sizeLimit) {
            const outputPath = safelyJoinPath(this.unzippedPath, entry.path);
            writeFilePromises.push(
              new Promise<void>((resolve, reject) => {
                const writeStream = fs.createWriteStream(outputPath, { flags: "wx", mode: 0o600 });
                let writtenBytes = 0;
                let exceededLimit = false;
                let settled = false;

                const removePartialFile = () => {
                  fs.promises.unlink(outputPath).catch(err => {
                    if (err.code !== "ENOENT") {
                      winston.warn(`Failed to remove partial unzipped file ${outputPath}: ${err.message}`);
                    }
                  });
                };

                const finishError = (err: Error) => {
                  if (settled) return;
                  settled = true;
                  writeStream.destroy();
                  removePartialFile();
                  reject(err);
                };

                writeStream.on("error", finishError);
                entry.on("error", finishError);

                // Enforce the actual decompressed size even if the ZIP header lies about uncompressedSize.
                entry.on("data", (chunk: Buffer) => {
                  if (exceededLimit || settled) return;
                  writtenBytes += chunk.length;
                  if (writtenBytes > sizeLimit) {
                    exceededLimit = true;
                    writeStream.destroy();
                    removePartialFile();
                    result.status[entry.path] = { sizeExceededLimit: true };
                    return;
                  }
                  if (!writeStream.write(chunk)) {
                    entry.pause();
                    writeStream.once("drain", () => {
                      if (!exceededLimit && !settled) entry.resume();
                    });
                  }
                });

                entry.on("end", () => {
                  if (settled) return;
                  if (exceededLimit) {
                    settled = true;
                    resolve();
                    return;
                  }
                  writeStream.end();
                });

                writeStream.on("finish", () => {
                  if (settled || exceededLimit) return;
                  settled = true;
                  result.status[entry.path] = { success: true, path: outputPath };
                  resolve();
                });
              })
            );

            return;
          } else {
            // Size exceeded the limit
            result.status[entry.path] = { sizeExceededLimit: true };
          }
        }

        // Ignore this file
        entry.autodrain();
      })
      .promise();

    winston.verbose(`SubmissionFile.unzip: awaiting writing unzipped files of ${this.path}`);

    await Promise.all(writeFilePromises);

    winston.verbose(`SubmissionFile.unzip: unzipped ${this.path}`);

    return result;
  }

  dispose() {
    // No need to await
    fsNative.remove(this.path);
    fsNative.remove(this.unzippedPath);
  }
}
