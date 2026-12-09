import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const fsNative = require("../../build/Release/fs_native.node");

const root = await mkdtemp(join(tmpdir(), "libreoj-fs-native-"));

try {
  // 1. chmodown must never follow file or directory symlinks, nor block on FIFOs
  const hostTargetDir = join(root, "host-target-dir");
  const hostTargetFile = join(root, "host-target-file");
  const hostTargetInner = join(hostTargetDir, "inner");
  await mkdir(hostTargetDir, { mode: 0o700 });
  await writeFile(hostTargetFile, "original-host-secret\n", { mode: 0o600 });
  await writeFile(hostTargetInner, "inner-secret\n", { mode: 0o600 });
  await chmod(hostTargetDir, 0o700);
  await chmod(hostTargetFile, 0o600);
  await chmod(hostTargetInner, 0o600);

  const sandboxMountDir = join(root, "sandbox-mount");
  await mkdir(sandboxMountDir, { mode: 0o700 });
  await writeFile(join(sandboxMountDir, "regular.txt"), "ok\n", { mode: 0o600 });
  await symlink(hostTargetFile, join(sandboxMountDir, "link-to-file"));
  await symlink(hostTargetDir, join(sandboxMountDir, "link-to-dir"));
  execFileSync("mkfifo", [join(sandboxMountDir, "named-pipe")]);

  await fsNative.chmodown(sandboxMountDir, { mode: 0o755 });

  assert.equal((await stat(join(sandboxMountDir, "regular.txt"))).mode & 0o777, 0o755);
  assert.equal((await stat(hostTargetFile)).mode & 0o777, 0o600);
  assert.equal((await stat(hostTargetDir)).mode & 0o777, 0o700);
  assert.equal((await stat(hostTargetInner)).mode & 0o777, 0o600);

  const symlinkRoot = join(root, "symlink-root");
  await symlink(hostTargetDir, symlinkRoot);
  await assert.rejects(() => fsNative.chmodown(symlinkRoot, { mode: 0o755 }));
  assert.equal((await stat(hostTargetDir)).mode & 0o777, 0o700);

  // 2. calcSize must not follow a symlink pointing to a directory or large file
  const largeDir = join(root, "large-dir");
  await mkdir(largeDir);
  await writeFile(join(largeDir, "blob.bin"), Buffer.alloc(1024 * 1024, 0x41));
  const linkToLargeDir = join(root, "link-to-large-dir");
  await symlink(largeDir, linkToLargeDir);
  const linkSize = await fsNative.calcSize(linkToLargeDir);
  assert.equal(linkSize, (await lstat(linkToLargeDir)).size);
  assert(linkSize < 4096);

  // 3. copy must replace a destination symlink rather than overwriting the symlink target
  const copySrc = join(root, "copy-src.txt");
  const copyDstLink = join(root, "copy-dst-link");
  await writeFile(copySrc, "new-input-data\n");
  await symlink(hostTargetFile, copyDstLink);
  await fsNative.copy(copySrc, copyDstLink);
  assert.equal((await lstat(copyDstLink)).isFile(), true);
  assert.equal(await readFile(copyDstLink, "utf8"), "new-input-data\n");
  assert.equal(await readFile(hostTargetFile, "utf8"), "original-host-secret\n");

  // 4. copy must reject FIFOs instead of hanging
  const fifoSrcDir = join(root, "fifo-src-dir");
  const fifoDstDir = join(root, "fifo-dst-dir");
  await mkdir(fifoSrcDir);
  execFileSync("mkfifo", [join(fifoSrcDir, "pipe")]);
  await assert.rejects(() => fsNative.copy(fifoSrcDir, fifoDstDir));

  // 5. emptyDir must refuse a symlink root and delete contained symlinks without touching targets
  await assert.rejects(() => fsNative.emptyDir(symlinkRoot));
  assert.equal(await readFile(hostTargetInner, "utf8"), "inner-secret\n");

  await fsNative.emptyDir(sandboxMountDir);
  assert.equal(await readFile(hostTargetFile, "utf8"), "original-host-secret\n");
  assert.equal(await readFile(hostTargetInner, "utf8"), "inner-secret\n");
} finally {
  await rm(root, { recursive: true, force: true });
}
