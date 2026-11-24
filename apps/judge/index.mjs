import child_process from "child_process";
import fs from "node:fs";
import yaml from "js-yaml";
import { getWorkerPoolSize } from "./worker-pool.mjs";

/**
 * Start judge service and restart it when connection lost.
 *
 * Exit code = 100 means connection lost.
 */

while (true) {
  // libuv reads UV_THREADPOOL_SIZE before the child's application code runs.
  const env = { ...process.env };
  if (env.LIBREOJ_JUDGE_CONFIG_FILE) {
    const config = yaml.load(fs.readFileSync(env.LIBREOJ_JUDGE_CONFIG_FILE, "utf8"));
    env.UV_THREADPOOL_SIZE = String(getWorkerPoolSize(config, env.UV_THREADPOOL_SIZE));
  }
  const child = child_process.fork("./src/index", { env });

  child.on("error", error => {
    console.error(error);
    child.kill("SIGKILL");
    process.exit(-1);
  });

  await new Promise(resolve => {
    child.on("exit", code => {
      // 100: Disconnected
      if (code === 100) {
        // Restart child
        return resolve();
      }

      process.exit(code);
    });
  });
}
