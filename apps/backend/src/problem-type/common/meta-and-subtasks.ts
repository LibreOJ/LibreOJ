/* eslint-disable no-throw-literal */

import toposort from "toposort";

import { restrictProperties } from "./restrict-properties";

import { ProblemFileEntity } from "../../problem/problem-file.entity";
import { isValidFilename } from "../../common/validators";

const DEFAULT_FULL_SCORE = 100;
const MAX_FULL_SCORE = 100000;
const POINTS_EPSILON = 1e-6;

interface JudgeInfoWithMetaAndSubtasks {
  timeLimit?: number;
  memoryLimit?: number;
  fullScore?: number;

  fileIo?: {
    inputFilename: string;
    outputFilename: string;
  };

  runSamples?: boolean;

  subtasks?: {
    timeLimit?: number;
    memoryLimit?: number;
    scoringType: "Sum" | "GroupMin" | "GroupMul";
    points?: number;
    dependencies?: number[];

    testcases: {
      inputFile?: string;
      outputFile?: string;

      userOutputFilename?: string;

      timeLimit?: number;
      memoryLimit?: number;
      points?: number;
    }[];
  }[];
}

// Official LibreOJ stored percentages inside Sum subtasks. Earlier builds of
// this fork also omitted fullScore for 100-point problems, so an unmarked
// configuration that is valid in both formats needs an explicit preference.
export function normalizeStoredPoints(info: JudgeInfoWithMetaAndSubtasks, preferPercentages: boolean): void {
  if (!info || info.fullScore != null || !Array.isArray(info.subtasks)) return;

  const { subtasks } = info;
  const remaining = DEFAULT_FULL_SCORE - subtasks.reduce((sum, subtask) => sum + (subtask.points ?? 0), 0);
  const unspecified = subtasks.filter(subtask => subtask.points == null).length;
  const defaultPoints = unspecified ? remaining / unspecified : 0;
  const sums = subtasks.filter(subtask => subtask.scoringType === "Sum");
  const legacy =
    preferPercentages ||
    sums.some(subtask => {
      const total = subtask.testcases.reduce((sum, testcase) => sum + (testcase.points ?? 0), 0);
      return total > (subtask.points ?? defaultPoints) + POINTS_EPSILON;
    });
  if (!legacy) return;

  for (const subtask of sums) {
    const limit = subtask.points ?? defaultPoints;
    for (const testcase of subtask.testcases) {
      if (testcase.points != null) testcase.points = (testcase.points * limit) / DEFAULT_FULL_SCORE;
    }
  }
  info.fullScore = DEFAULT_FULL_SCORE;
}

interface ValidateMetaAndSubtasksOptions {
  enableTimeMemoryLimit: boolean;
  hardTimeLimit?: number;
  hardMemoryLimit?: number;
  testcaseLimit?: number;

  enableFileIo: boolean;
  enableInputFile: boolean | "optional";
  enableOutputFile: boolean | "optional";
  enableUserOutputFilename: boolean;
}

export function validateMetaAndSubtasks(
  judgeInfo: JudgeInfoWithMetaAndSubtasks,
  testData: ProblemFileEntity[],
  options: ValidateMetaAndSubtasksOptions
): void {
  const validateTimeLimit = (
    timeLimit: number,
    scope: "TASK" | "SUBTASK" | "TESTCASE",
    subtaskId?: number,
    testcaseId?: number
  ) => {
    if (scope !== "TASK" && timeLimit == null) return;
    if (!Number.isSafeInteger(timeLimit) || timeLimit <= 0)
      throw [`INVALID_TIME_LIMIT_${scope}`, subtaskId + 1, testcaseId + 1];
    if (options.hardTimeLimit != null && timeLimit > options.hardTimeLimit)
      throw [`TIME_LIMIT_TOO_LARGE_${scope}`, subtaskId + 1, testcaseId + 1, timeLimit];
  };

  const validateMemoryLimit = (
    memoryLimit: number,
    scope: "TASK" | "SUBTASK" | "TESTCASE",
    subtaskId?: number,
    testcaseId?: number
  ) => {
    if (scope !== "TASK" && memoryLimit == null) return;
    if (!Number.isSafeInteger(memoryLimit) || memoryLimit <= 0)
      throw [`INVALID_MEMORY_LIMIT_${scope}`, subtaskId + 1, testcaseId + 1];
    if (options.hardMemoryLimit != null && memoryLimit > options.hardMemoryLimit)
      throw [`MEMORY_LIMIT_TOO_LARGE_${scope}`, subtaskId + 1, testcaseId + 1, memoryLimit];
  };

  if (judgeInfo.fullScore != null) {
    if (!Number.isSafeInteger(judgeInfo.fullScore) || judgeInfo.fullScore <= 0 || judgeInfo.fullScore > MAX_FULL_SCORE)
      throw ["INVALID_FULL_SCORE", judgeInfo.fullScore];
  }
  const fullScore = judgeInfo.fullScore ?? DEFAULT_FULL_SCORE;

  if (options.enableTimeMemoryLimit) {
    validateTimeLimit(judgeInfo.timeLimit, "TASK");
    validateMemoryLimit(judgeInfo.memoryLimit, "TASK");
  }

  if (options.enableFileIo && judgeInfo.fileIo) {
    if (typeof judgeInfo.fileIo.inputFilename !== "string" || !isValidFilename(judgeInfo.fileIo.inputFilename))
      throw ["INVALID_FILEIO_FILENAME", judgeInfo.fileIo.inputFilename];
    if (typeof judgeInfo.fileIo.outputFilename !== "string" || !isValidFilename(judgeInfo.fileIo.outputFilename))
      throw ["INVALID_FILEIO_FILENAME", judgeInfo.fileIo.outputFilename];
  }
  if (judgeInfo.subtasks && !judgeInfo.subtasks.length) throw ["NO_TESTCASES"];

  const subtasks = judgeInfo.subtasks || [];
  let sumSpecifiedSubtasks = 0;
  let countUnspecifiedSubtasks = 0;
  subtasks.forEach((subtask, i) => {
    const { points } = subtask;
    if (points != null) {
      if (typeof points !== "number" || !Number.isFinite(points) || points < 0 || points > fullScore + POINTS_EPSILON)
        throw ["INVALID_POINTS_SUBTASK", i + 1, points];
      sumSpecifiedSubtasks += points;
    } else {
      countUnspecifiedSubtasks += 1;
    }
  });
  if (sumSpecifiedSubtasks > fullScore + POINTS_EPSILON) {
    throw ["POINTS_SUM_UP_TO_LARGER_THAN_FULL_SCORE_SUBTASKS", sumSpecifiedSubtasks, fullScore];
  }
  if (subtasks.length > 0 && countUnspecifiedSubtasks === 0 && sumSpecifiedSubtasks < fullScore - POINTS_EPSILON) {
    throw ["POINTS_SUM_LESS_THAN_FULL_SCORE_SUBTASKS", sumSpecifiedSubtasks, fullScore];
  }
  const defaultSubtaskPoints =
    countUnspecifiedSubtasks > 0 ? (fullScore - sumSpecifiedSubtasks) / countUnspecifiedSubtasks : 0;

  // Used to check duplicated user output filenames
  const userOutputFilenames: [filename: string, subtaskIndex: number, testcaseIndex: number][] = [];

  // [A, B] means B depends on A
  const edges: [number, number][] = [];
  subtasks.forEach((subtask, i) => {
    const { timeLimit, memoryLimit, scoringType, points, dependencies, testcases } = subtask;

    if (options.enableTimeMemoryLimit) {
      if (timeLimit != null) validateTimeLimit(timeLimit, "SUBTASK", i);
      if (memoryLimit != null) validateMemoryLimit(memoryLimit, "SUBTASK", i);
    } else {
      delete subtask.timeLimit;
      delete subtask.memoryLimit;
    }

    if (!["Sum", "GroupMin", "GroupMul"].includes(scoringType)) {
      throw ["INVALID_SCORING_TYPE", i + 1, scoringType];
    }

    if (Array.isArray(dependencies)) {
      dependencies.forEach(dependency => {
        if (!Number.isSafeInteger(dependency) || dependency < 0 || dependency >= subtasks.length)
          throw ["INVALID_DEPENDENCY", i + 1, dependency];
        edges.push([dependency, i]);
      });
    } else delete subtask.dependencies;

    if (!Array.isArray(testcases) || testcases.length === 0) throw ["SUBTASK_HAS_NO_TESTCASES", i + 1];

    restrictProperties(subtask, ["timeLimit", "memoryLimit", "scoringType", "points", "dependencies", "testcases"]);

    const subtaskFullScore = points != null ? points : defaultSubtaskPoints;

    testcases.forEach((testcase, j) => {
      // eslint-disable-next-line @typescript-eslint/no-shadow
      const { inputFile, outputFile, userOutputFilename, timeLimit, memoryLimit, points } = testcase;

      if (options.enableInputFile) {
        if (
          !(
            testData.some(file => file.filename === inputFile) ||
            (inputFile == null && options.enableInputFile === "optional")
          )
        )
          throw ["NO_SUCH_INPUT_FILE", i + 1, j + 1, inputFile];
      } else delete testcase.inputFile;

      if (options.enableOutputFile) {
        if (
          !(
            testData.some(file => file.filename === outputFile) ||
            (outputFile == null && options.enableOutputFile === "optional")
          )
        )
          throw ["NO_SUCH_OUTPUT_FILE", i + 1, j + 1, outputFile];
      } else delete testcase.outputFile;

      if (options.enableUserOutputFilename) {
        if (
          (typeof userOutputFilename !== "string" && userOutputFilename != null) ||
          (userOutputFilename && !isValidFilename(userOutputFilename))
        )
          throw ["INVALID_USER_OUTPUT_FILENAME", i + 1, j + 1, userOutputFilename];

        const realUserOutputFilename = userOutputFilename || outputFile;
        const duplicateIndex = userOutputFilenames.findIndex(([filename]) => filename === realUserOutputFilename);
        if (duplicateIndex !== -1) {
          const [, duplicateSubtaskIndex, duplicateTestcaseIndex] = userOutputFilenames[duplicateIndex];
          throw [
            "DUPLICATE_USER_OUTPUT_FILENAME",
            i + 1,
            j + 1,
            realUserOutputFilename,
            duplicateSubtaskIndex + 1,
            duplicateTestcaseIndex + 1
          ];
        }

        userOutputFilenames.push([realUserOutputFilename, i, j]);
      } else delete testcase.userOutputFilename;

      if (options.enableTimeMemoryLimit) {
        if (timeLimit != null) validateTimeLimit(timeLimit, "TESTCASE", i, j);
        if (memoryLimit != null) validateMemoryLimit(memoryLimit, "TESTCASE", i, j);
      } else {
        delete testcase.timeLimit;
        delete testcase.memoryLimit;
      }

      if (scoringType === "Sum") {
        if (
          points != null &&
          (typeof points !== "number" ||
            !Number.isFinite(points) ||
            points < 0 ||
            points > subtaskFullScore + POINTS_EPSILON)
        )
          throw ["INVALID_POINTS_TESTCASE", i + 1, j + 1, points];
      } else {
        delete testcase.points;
      }

      restrictProperties(testcase, [
        "inputFile",
        "outputFile",
        "userOutputFilename",
        "timeLimit",
        "memoryLimit",
        "points"
      ]);
    });

    if (scoringType === "Sum") {
      const sum = testcases.reduce((s, testcase) => s + (testcase.points ?? 0), 0);
      const countUnspecified = testcases.filter(testcase => testcase.points == null).length;
      const roundedSubtaskFullScore = Math.round(subtaskFullScore * 100) / 100;
      if (sum > subtaskFullScore + POINTS_EPSILON) {
        throw ["POINTS_SUM_UP_TO_LARGER_THAN_SUBTASK_TESTCASES", i + 1, sum, roundedSubtaskFullScore];
      }
      if (countUnspecified === 0 && sum < subtaskFullScore - POINTS_EPSILON) {
        throw ["POINTS_SUM_LESS_THAN_SUBTASK_TESTCASES", i + 1, sum, roundedSubtaskFullScore];
      }
    }
  });

  try {
    toposort.array(
      (judgeInfo.subtasks || []).map((subtask, i) => i),
      edges
    );
  } catch (e) {
    throw ["CYCLICAL_SUBTASK_DEPENDENCY"];
  }

  if (
    options.testcaseLimit != null &&
    judgeInfo.subtasks &&
    judgeInfo.subtasks.reduce((count, subtask) => count + subtask.testcases.length, 0) > options.testcaseLimit
  )
    throw ["TOO_MANY_TESTCASES"];
}
