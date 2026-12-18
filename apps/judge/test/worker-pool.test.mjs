import assert from "node:assert/strict";
import test from "node:test";
import { getWorkerPoolSize } from "../worker-pool.mjs";

test("reserve I/O workers while all concurrent communication sandboxes are waiting", () => {
  const config = { maxConcurrentTasks: 3, taskWorkingDirectories: ["a", "b", "c", "d"] };
  assert.equal(getWorkerPoolSize(config), 3 * 9 + 4);
  assert.equal(getWorkerPoolSize(config, "4"), 3 * 9 + 4);
  assert.equal(getWorkerPoolSize(config, "64"), 64);
  assert.equal(getWorkerPoolSize({ ...config, maxConcurrentTasks: 10 }), 4 * 9 + 4);
});
