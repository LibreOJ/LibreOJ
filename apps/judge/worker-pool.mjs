import { MAX_COMMUNICATION_PROCESSES } from "@libreoj/judge-protocol";

// Each waitpid occupies one libuv worker until the sandbox exits. Keep workers
// available for the filesystem operations needed to start the next process.
const sandboxesPerTask = 1 + MAX_COMMUNICATION_PROCESSES;
const ioWorkers = 4;

export function getWorkerPoolSize({ maxConcurrentTasks, taskWorkingDirectories }, configuredSize) {
  const tasks = Math.min(maxConcurrentTasks, taskWorkingDirectories.length);
  const minimum = tasks * sandboxesPerTask + ioWorkers;
  if (minimum > 1024) {
    throw new Error("Too many concurrent sandbox waits for libuv. Reduce maxConcurrentTasks per judge client.");
  }
  return Math.max(minimum, Number.parseInt(configuredSize, 10) || 0);
}
