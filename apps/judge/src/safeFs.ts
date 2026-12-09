import fs from "fs";
import path from "path";

import * as fsNative from "./fsNative";
import { Disposer, FileDescriptor } from "./posixUtils";

/* eslint-disable no-bitwise */
const OPEN_READ_REGULAR_FLAGS = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const OPEN_WRITE_NEW_HOST_FILE_FLAGS =
  fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
/* eslint-enable no-bitwise */

export class NonRegularFileError extends Error {
  constructor(public readonly filePath: string, public readonly reason: string) {
    super(`Expected a regular file at ${filePath}, got ${reason}`);
    this.name = "NonRegularFileError";
  }
}

export function isValidSingleFilename(filename: string): boolean {
  return (
    typeof filename === "string" &&
    filename.length > 0 &&
    filename !== "." &&
    filename !== ".." &&
    !filename.includes("/") &&
    !filename.includes("\0")
  );
}

export function assertValidSingleFilename(filename: string, label: string): void {
  if (!isValidSingleFilename(filename)) {
    throw new Error(`Invalid ${label}: ${JSON.stringify(filename)}`);
  }
}

export async function ensureHostIoDirectory(dirPath: string): Promise<void> {
  await fsNative.ensureDir(dirPath);
  await fs.promises.chmod(dirPath, 0o700);
}

export async function openRegularFileReadOnly(filePath: string): Promise<fs.promises.FileHandle | null> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(filePath, OPEN_READ_REGULAR_FLAGS);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    if (e.code === "ELOOP" || e.code === "EISDIR" || e.code === "ENXIO") {
      throw new NonRegularFileError(filePath, e.code);
    }
    throw e;
  }

  const stat = await handle.stat();
  if (!stat.isFile()) {
    await handle.close();
    throw new NonRegularFileError(filePath, "NOT_REGULAR_FILE");
  }

  return handle;
}

export async function getRegularFileSize(filePath: string): Promise<number | null> {
  try {
    const stat = await fs.promises.lstat(filePath);
    return stat.isFile() ? stat.size : null;
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
}

export async function writeHostFileExclusive(filePath: string, data: string | Buffer, mode = 0o600): Promise<void> {
  const handle = await fs.promises.open(filePath, OPEN_WRITE_NEW_HOST_FILE_FLAGS, mode);
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
}

function openRawFd(filePath: string, flags: number, mode?: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const callback = (err: Error, fd: number) => {
      if (err) reject(err);
      else resolve(fd);
    };
    if (mode === undefined) fs.open(filePath, flags, callback);
    else fs.open(filePath, flags, mode, callback);
  });
}

function fstatRawFd(fd: number): Promise<fs.Stats> {
  return new Promise((resolve, reject) => {
    fs.fstat(fd, (err, stat) => {
      if (err) reject(err);
      else resolve(stat);
    });
  });
}

export async function createHostIoWriteFd(filePath: string, disposer: Disposer, mode = 0o600): Promise<FileDescriptor> {
  const fd = await openRawFd(filePath, OPEN_WRITE_NEW_HOST_FILE_FLAGS, mode);
  return new FileDescriptor(fd, disposer);
}

export async function openHostReadOnlyFd(filePath: string, disposer: Disposer): Promise<FileDescriptor> {
  let fd: number;
  try {
    fd = await openRawFd(filePath, OPEN_READ_REGULAR_FLAGS);
  } catch (e) {
    if (e.code === "ELOOP" || e.code === "EISDIR" || e.code === "ENXIO") {
      throw new NonRegularFileError(filePath, e.code);
    }
    throw e;
  }

  try {
    const stat = await fstatRawFd(fd);
    if (!stat.isFile()) {
      throw new NonRegularFileError(filePath, "NOT_REGULAR_FILE");
    }
    return new FileDescriptor(fd, disposer);
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

/**
 * Safely extract a user-produced regular file from a sandbox-writable directory
 * into a host-only directory without following symlinks or blocking on special files.
 */
export async function extractRegularFileFromSandbox(sandboxFilePath: string, hostDestPath: string): Promise<boolean> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await openRegularFileReadOnly(sandboxFilePath);
  } catch (e) {
    if (e instanceof NonRegularFileError) return false;
    throw e;
  }

  if (!handle) return false;

  try {
    const srcStat = await handle.stat();
    await fs.promises.rename(sandboxFilePath, hostDestPath);

    const dstStat = await fs.promises.lstat(hostDestPath);
    if (!dstStat.isFile() || dstStat.dev !== srcStat.dev || dstStat.ino !== srcStat.ino) {
      await fs.promises.unlink(hostDestPath).catch(e => {
        if (e.code !== "ENOENT") throw e;
      });
      throw new Error(`Extracted file identity mismatch for ${hostDestPath}`);
    }

    if (typeof process.getuid === "function" && process.getuid() === 0) {
      await handle.chown(0, 0);
    }
    await handle.chmod(0o600);
    return true;
  } finally {
    await handle.close();
  }
}

export async function findUnsupportedEntryInDirectory(dirPath: string, relativeBase = ""): Promise<string | null> {
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name);
    const entryRelativePath = relativeBase ? path.join(relativeBase, entry.name) : entry.name;
    if (entry.isDirectory()) {
      const nested = await findUnsupportedEntryInDirectory(entryPath, entryRelativePath);
      if (nested) return nested;
    } else if (!entry.isFile() && !entry.isSymbolicLink()) {
      return entryRelativePath;
    }
  }
  return null;
}
