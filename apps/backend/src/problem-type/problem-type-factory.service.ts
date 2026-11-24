import { Injectable } from "@nestjs/common";

import { ProblemTypeServiceInterface } from "./problem-type-service.interface";

import { ProblemTypeTraditionalService } from "./types/traditional/problem-type.service";

import { ProblemTypeInteractionService } from "./types/interaction/problem-type.service";

import { ProblemTypeSubmitAnswerService } from "./types/submit-answer/problem-type.service";

import { ProblemTypeCommunicationService } from "./types/communication/problem-type.service";

import { ProblemType } from "../problem/problem.entity";
import { SubmissionContent } from "../submission/submission-content.interface";
import { SubmissionTestcaseResult } from "../submission/submission-progress.interface";
import { ProblemJudgeInfo } from "../problem/problem-judge-info.interface";

@Injectable()
export class ProblemTypeFactoryService {
  private readonly typeServices: Record<
    ProblemType,
    ProblemTypeServiceInterface<ProblemJudgeInfo, SubmissionContent, SubmissionTestcaseResult>
  >;

  constructor(
    private readonly problemTypeTraditionalService: ProblemTypeTraditionalService,
    private readonly problemTypeInteractionService: ProblemTypeInteractionService,
    private readonly problemTypeSubmitAnswerService: ProblemTypeSubmitAnswerService,
    private readonly problemTypeCommunicationService: ProblemTypeCommunicationService
  ) {
    this.typeServices = {
      [ProblemType.Traditional]: this.problemTypeTraditionalService,
      [ProblemType.Interaction]: this.problemTypeInteractionService,
      [ProblemType.SubmitAnswer]: this.problemTypeSubmitAnswerService,
      [ProblemType.Communication]: this.problemTypeCommunicationService
    };
  }

  type(
    problemType: ProblemType
  ): ProblemTypeServiceInterface<ProblemJudgeInfo, SubmissionContent, SubmissionTestcaseResult> {
    return this.typeServices[problemType];
  }
}
