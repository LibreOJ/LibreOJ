const assert = require("node:assert/strict");
const test = require("node:test");
const ts = require("typescript");
const winston = require("winston");
winston.add(new winston.transports.Console({ silent: true }));
const { register } = require("@swc-node/register/register");
register({ module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, { exts: [".ts"] });

const {
  normalizeStoredPoints,
  validateMetaAndSubtasks
} = require("../../backend/src/problem-type/common/meta-and-subtasks");
// Use cached testcase results so the real scoring loop needs no sandbox or running judge.
require.cache[require.resolve("../src/taskQueue")] = { exports: {} };
require.cache[require.resolve("../src/task/submission")] = { exports: require("@libreoj/judge-protocol") };
const { runCommonTask } = require("../src/task/submission/common");

async function score(judgeInfo, scores) {
  validateMetaAndSubtasks(judgeInfo, [], {});
  const visited = [];
  let result;
  await runCommonTask({
    task: {
      extraInfo: { judgeInfo },
      events: {
        startedRunning() {},
        testcaseWillEnqueue(i, j) {
          visited.push([i, j]);
          const score = scores[i][j];
          return { score, status: score === 100 ? "Accepted" : score === 0 ? "WrongAnswer" : "PartiallyCorrect" };
        },
        testcaseFinished() {},
        subtaskScoreUpdated() {},
        finished(status, points) {
          result = { status, points, visited };
        }
      }
    }
  });
  return result;
}

test("official percentage weights convert once, including partially specified siblings", async () => {
  const info = {
    subtasks: [
      { scoringType: "Sum", points: 40, testcases: [{ points: 50 }, { points: 50 }] },
      { scoringType: "Sum", testcases: [{ points: 25 }, {}] }
    ]
  };
  normalizeStoredPoints(info, false);
  normalizeStoredPoints(info, true);
  assert.equal(info.fullScore, 100);
  assert.deepEqual(info.subtasks[0].testcases, [{ points: 20 }, { points: 20 }]);
  assert.deepEqual(info.subtasks[1].testcases, [{ points: 15 }, {}]);
  assert.equal(
    (
      await score(info, [
        [100, 100],
        [0, 0]
      ])
    ).points,
    40
  );
  assert.equal(
    (
      await score(info, [
        [100, 100],
        [0, 100]
      ])
    ).points,
    85
  );
});

test("ambiguous configurations preserve actual points unless legacy mode is enabled", async () => {
  const info = {
    subtasks: [
      { scoringType: "Sum", points: 50, testcases: [{ points: 25 }, {}] },
      { scoringType: "GroupMin", points: 50, testcases: [{}] }
    ]
  };
  normalizeStoredPoints(info, false);
  assert.equal((await score(info, [[100, 0], [0]])).points, 25);
  normalizeStoredPoints(info, true);
  assert.equal(info.subtasks[0].testcases[0].points, 12.5);
  assert.equal((await score(info, [[100, 0], [0]])).points, 13);
});

test("GroupMul continues until the ratio actually reaches zero", async () => {
  const info = { fullScore: 100000, subtasks: [{ scoringType: "GroupMul", testcases: [{}, {}, {}, {}] }] };
  const result = await score(info, [[1, 1, 0, 100]]);
  assert.equal(result.points, 0);
  assert.deepEqual(result.visited, [
    [0, 0],
    [0, 1],
    [0, 2]
  ]);
});

test("a dependency with one point out of 500 permits the next subtask", async () => {
  const info = {
    fullScore: 1000,
    subtasks: [
      { scoringType: "Sum", points: 500, testcases: [{ points: 1 }, {}] },
      { scoringType: "Sum", dependencies: [0], testcases: [{}] }
    ]
  };
  normalizeStoredPoints(info, true);
  assert.equal((await score(info, [[100, 0], [100]])).points, 501);
  assert.equal((await score(info, [[0, 0], [100]])).visited.length, 2);
  assert.equal((await score(info, [[100, 100], [100]])).status, "Accepted");
});
