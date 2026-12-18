import objectHash from "object-hash";
import { MAX_COMMUNICATION_PROCESSES } from "@libreoj/judge-protocol";

import { SubmissionTask, ProblemSample } from "..";
import { getFileHash } from "../../../file";
import { hashData } from "../../../utils";

import { ExtraParametersCommunication, SubmissionContentCommunication, TestcaseResultCommunication } from ".";
import { validateJudgeInfoSubtasks, validateJudgeInfoExtraSourceFiles } from "../common";

export interface TestcaseConfig {
  inputFile?: string;
  outputFile?: string;
  timeLimit?: number;
  memoryLimit?: number;
  points?: number;
}

export interface CommunicationTargetConfig {
  id: string;
  name?: string;
  extraSourceFiles?: Partial<Record<string, Record<string, string>>>;
}

export interface CommunicationProcessConfig {
  target: string;
}

export interface JudgeInfoCommunication {
  fullScore?: number;
  timeLimit?: number;
  memoryLimit?: number;
  runSamples?: boolean;

  targets: CommunicationTargetConfig[];

  communication: {
    mode: "sequential" | "parallel";
    timeAccounting?: "sum" | "max";
    processes: CommunicationProcessConfig[];
  };

  manager: {
    language: string;
    compileAndRunOptions: unknown;
    filename: string;
    timeLimit?: number;
    memoryLimit?: number;
  };

  subtasks: {
    timeLimit?: number;
    memoryLimit?: number;
    testcases: TestcaseConfig[];
    scoringType: "Sum" | "GroupMin" | "GroupMul";
    points?: number;
    dependencies?: number[];
  }[];
}

/* eslint-disable no-throw-literal */
export async function validateJudgeInfo(
  task: SubmissionTask<
    JudgeInfoCommunication,
    SubmissionContentCommunication,
    TestcaseResultCommunication,
    ExtraParametersCommunication
  >
): Promise<void> {
  const { judgeInfo, testData } = task.extraInfo;

  validateJudgeInfoSubtasks(judgeInfo, testData, true, "optional");

  if (!Array.isArray(judgeInfo.targets) || judgeInfo.targets.length === 0) throw "No communication targets configured.";
  const targetIds = new Set<string>();
  for (const target of judgeInfo.targets) {
    if (!target?.id) throw "Communication target is missing an id.";
    if (targetIds.has(target.id)) throw `Duplicate communication target id: ${target.id}.`;
    targetIds.add(target.id);
    validateJudgeInfoExtraSourceFiles(target, testData);
  }

  if (!judgeInfo.communication || !["sequential", "parallel"].includes(judgeInfo.communication.mode))
    throw "Invalid communication mode.";
  if (!Array.isArray(judgeInfo.communication.processes) || judgeInfo.communication.processes.length === 0)
    throw "No communication processes configured.";
  if (judgeInfo.communication.processes.length > MAX_COMMUNICATION_PROCESSES)
    throw `Too many communication processes (maximum ${MAX_COMMUNICATION_PROCESSES}).`;
  for (const proc of judgeInfo.communication.processes) {
    if (!targetIds.has(proc.target)) throw `Communication process references unknown target: ${proc.target}.`;
  }

  if (!judgeInfo.manager) throw "Manager not configured.";
  if (!(judgeInfo.manager.filename in testData)) throw `Manager ${judgeInfo.manager.filename} doesn't exist.`;
}
/* eslint-enable no-throw-literal */

export function getManagerMeta(judgeInfo: JudgeInfoCommunication) {
  const { manager } = judgeInfo;

  return {
    ...manager,
    filename: null,
    timeLimit: manager.timeLimit || judgeInfo.timeLimit,
    memoryLimit: manager.memoryLimit || judgeInfo.memoryLimit
  };
}

export async function hashSampleTestcase(
  judgeInfo: JudgeInfoCommunication,
  sample: ProblemSample,
  [targetCompileResults, managerCompileResult]: ExtraParametersCommunication
) {
  return objectHash({
    communication: judgeInfo.communication,
    manager: getManagerMeta(judgeInfo),
    inputDataHash: await hashData(sample.inputData),
    outputDataHash: sample.outputData ? await hashData(sample.outputData) : null,
    timeLimit: judgeInfo.timeLimit,
    memoryLimit: judgeInfo.memoryLimit,
    compileTaskHashes: Object.fromEntries(
      Object.entries(targetCompileResults).map(([id, res]) => [id, res.compileTaskHash])
    ),
    managerCompileTaskHash: managerCompileResult.compileTaskHash
  });
}

export async function hashTestcase(
  judgeInfo: JudgeInfoCommunication,
  subtaskIndex: number,
  testcaseIndex: number,
  testData: Record<string, string>,
  [targetCompileResults, managerCompileResult]: ExtraParametersCommunication
) {
  const testcase = judgeInfo.subtasks[subtaskIndex].testcases[testcaseIndex];

  return objectHash({
    communication: judgeInfo.communication,
    manager: getManagerMeta(judgeInfo),
    inputDataHash: await getFileHash(testData[testcase.inputFile]),
    outputDataHash: testcase.outputFile ? await getFileHash(testData[testcase.outputFile]) : null,
    timeLimit: testcase.timeLimit || judgeInfo.subtasks[subtaskIndex].timeLimit || judgeInfo.timeLimit,
    memoryLimit: testcase.memoryLimit || judgeInfo.subtasks[subtaskIndex].memoryLimit || judgeInfo.memoryLimit,
    compileTaskHashes: Object.fromEntries(
      Object.entries(targetCompileResults).map(([id, res]) => [id, res.compileTaskHash])
    ),
    managerCompileTaskHash: managerCompileResult.compileTaskHash
  });
}
