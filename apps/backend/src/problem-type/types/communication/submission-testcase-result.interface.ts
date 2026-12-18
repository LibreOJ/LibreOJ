import { OmittableString } from "@libreoj/judge-protocol";

import { SubmissionTestcaseResult } from "../../../submission/submission-progress.interface";

export enum SubmissionTestcaseStatusCommunication {
  SystemError = "SystemError",

  RuntimeError = "RuntimeError",
  TimeLimitExceeded = "TimeLimitExceeded",
  MemoryLimitExceeded = "MemoryLimitExceeded",
  OutputLimitExceeded = "OutputLimitExceeded",

  PartiallyCorrect = "PartiallyCorrect",
  WrongAnswer = "WrongAnswer",
  Accepted = "Accepted",

  JudgementFailed = "JudgementFailed"
}

export interface SubmissionTestcaseProcessResultCommunication {
  target: string;
  status: string;
  code?: number;
  time?: number;
  memory?: number;
  userError?: OmittableString;
}

export interface SubmissionTestcaseResultCommunication extends SubmissionTestcaseResult {
  testcaseInfo: {
    timeLimit: number;
    memoryLimit: number;
    inputFile: string;
    outputFile?: string;
  };
  status: SubmissionTestcaseStatusCommunication;
  score: number;
  time?: number;
  memory?: number;
  input?: OmittableString;
  userError?: OmittableString;
  interactorMessage?: OmittableString;
  systemMessage?: OmittableString;
  processResults?: SubmissionTestcaseProcessResultCommunication[];
}
