import { ProblemJudgeInfo } from "../../../problem/problem-judge-info.interface";
import { CodeLanguage } from "../../../code-language/code-language.type";

export interface ProblemJudgeInfoCommunicationTarget {
  id: string;
  name?: string;
  extraSourceFiles?: Partial<Record<CodeLanguage, Record<string, string>>>;
}

export interface ProblemJudgeInfoCommunicationProcess {
  target: string;
}

export interface ProblemJudgeInfoCommunication extends ProblemJudgeInfo {
  timeLimit: number;
  memoryLimit: number;
  runSamples?: boolean;

  targets: ProblemJudgeInfoCommunicationTarget[];

  communication: {
    mode: "sequential" | "parallel";
    timeAccounting?: "sum" | "max";
    processes: ProblemJudgeInfoCommunicationProcess[];
  };

  manager: {
    language: CodeLanguage;
    compileAndRunOptions: unknown;
    filename: string;
    timeLimit?: number;
    memoryLimit?: number;
  };

  subtasks: {
    timeLimit?: number;
    memoryLimit?: number;

    testcases: {
      inputFile: string;
      outputFile?: string;
      timeLimit?: number;
      memoryLimit?: number;
      points?: number;
    }[];

    scoringType: "Sum" | "GroupMin" | "GroupMul";
    points?: number;
    dependencies?: number[];
  }[];
}
