import { Injectable } from "@nestjs/common";

import { MAX_COMMUNICATION_PROCESSES } from "@libreoj/judge-protocol";

import { ValidationError, validate } from "class-validator";
import { plainToClass } from "class-transformer";

import { SubmissionTestcaseResultCommunication } from "./submission-testcase-result.interface";
import { SubmissionContentCommunication } from "./submission-content.interface";
import { ProblemJudgeInfoCommunication } from "./problem-judge-info.interface";

import { ConfigService } from "../../../config/config.service";
import { ProblemFileEntity } from "../../../problem/problem-file.entity";
import { SubmissionProgress } from "../../../submission/submission-progress.interface";
import { CodeLanguageService } from "../../../code-language/code-language.service";
import { validateMetaAndSubtasks } from "../../common/meta-and-subtasks";
import { validateExtraSourceFiles } from "../../common/extra-source-files";
import { CodeLanguage } from "../../../code-language/code-language.type";
import { autoMatchInputToOutput } from "../../common/auto-match-input-output";
import { restrictProperties } from "../../common/restrict-properties";

import { ProblemTypeServiceInterface } from "../../problem-type-service.interface";

const MAX_COMMUNICATION_TARGETS = 8;
const MAX_CODE_SIZE_PER_TARGET = 1024 * 1024;
const TARGET_ID_REGEX = /^[a-zA-Z0-9_-]{1,32}$/;

@Injectable()
export class ProblemTypeCommunicationService
  implements
    ProblemTypeServiceInterface<
      ProblemJudgeInfoCommunication,
      SubmissionContentCommunication,
      SubmissionTestcaseResultCommunication
    >
{
  constructor(private configService: ConfigService, private codeLanguageService: CodeLanguageService) {}

  getDefaultJudgeInfo(): ProblemJudgeInfoCommunication {
    return {
      timeLimit: Math.min(1000, this.configService.config.resourceLimit.problemTimeLimit),
      memoryLimit: Math.min(512, this.configService.config.resourceLimit.problemMemoryLimit),
      runSamples: false,
      targets: [
        { id: "alice", name: "Alice" },
        { id: "bob", name: "Bob" }
      ],
      communication: {
        mode: "sequential",
        timeAccounting: "sum",
        processes: [{ target: "alice" }, { target: "bob" }]
      },
      manager: null,
      subtasks: null
    };
  }

  shouldUploadAnswerFile(): boolean {
    return false;
  }

  enableStatistics(): boolean {
    return true;
  }

  preprocessJudgeInfo(
    judgeInfo: ProblemJudgeInfoCommunication,
    testData: ProblemFileEntity[]
  ): ProblemJudgeInfoCommunication {
    return Array.isArray(judgeInfo.subtasks)
      ? judgeInfo
      : {
          ...judgeInfo,
          subtasks: autoMatchInputToOutput(testData, true)
        };
  }

  /* eslint-disable no-throw-literal */
  validateAndFilterJudgeInfo(
    judgeInfo: ProblemJudgeInfoCommunication,
    testData: ProblemFileEntity[],
    ignoreLimits: boolean
  ): void {
    const hardTimeLimit = ignoreLimits ? null : this.configService.config.resourceLimit.problemTimeLimit;
    const hardMemoryLimit = ignoreLimits ? null : this.configService.config.resourceLimit.problemMemoryLimit;

    validateMetaAndSubtasks(judgeInfo, testData, {
      enableTimeMemoryLimit: true,
      enableFileIo: false,
      enableInputFile: true,
      enableOutputFile: "optional",
      enableUserOutputFilename: false,
      hardTimeLimit,
      hardMemoryLimit,
      testcaseLimit: ignoreLimits ? null : this.configService.config.resourceLimit.problemTestcases
    });

    if (!Array.isArray(judgeInfo.targets) || judgeInfo.targets.length === 0) throw ["INVALID_COMMUNICATION_TARGETS"];
    if (judgeInfo.targets.length > MAX_COMMUNICATION_TARGETS)
      throw ["TOO_MANY_COMMUNICATION_TARGETS", judgeInfo.targets.length, MAX_COMMUNICATION_TARGETS];

    const targetIds = new Set<string>();
    judgeInfo.targets.forEach((target, index) => {
      if (!target || typeof target !== "object") throw ["INVALID_COMMUNICATION_TARGET", index + 1];
      if (typeof target.id !== "string" || !TARGET_ID_REGEX.test(target.id))
        throw ["INVALID_COMMUNICATION_TARGET_ID", index + 1, target.id];
      if (targetIds.has(target.id)) throw ["DUPLICATE_COMMUNICATION_TARGET_ID", target.id];
      targetIds.add(target.id);

      if (target.name != null && (typeof target.name !== "string" || target.name.length > 64))
        throw ["INVALID_COMMUNICATION_TARGET_NAME", index + 1];

      if (target.extraSourceFiles != null) {
        validateExtraSourceFiles(target, testData);
      }

      restrictProperties(target, ["id", "name", "extraSourceFiles"]);
    });

    const { communication } = judgeInfo;
    if (!communication || typeof communication !== "object") throw ["INVALID_COMMUNICATION_CONFIG"];
    if (!["sequential", "parallel"].includes(communication.mode))
      throw ["INVALID_COMMUNICATION_MODE", communication.mode];
    if (communication.timeAccounting != null && !["sum", "max"].includes(communication.timeAccounting))
      throw ["INVALID_COMMUNICATION_TIME_ACCOUNTING", communication.timeAccounting];
    if (!Array.isArray(communication.processes) || communication.processes.length === 0)
      throw ["INVALID_COMMUNICATION_PROCESSES"];
    if (communication.processes.length > MAX_COMMUNICATION_PROCESSES)
      throw ["TOO_MANY_COMMUNICATION_PROCESSES", communication.processes.length, MAX_COMMUNICATION_PROCESSES];

    communication.processes.forEach((proc, index) => {
      if (!proc || typeof proc !== "object" || typeof proc.target !== "string" || !targetIds.has(proc.target))
        throw ["INVALID_COMMUNICATION_PROCESS_TARGET", index + 1, proc?.target];
      restrictProperties(proc, ["target"]);
    });
    restrictProperties(communication, ["mode", "timeAccounting", "processes"]);

    const { manager } = judgeInfo;
    if (!manager || typeof manager !== "object") throw ["INVALID_MANAGER"];
    if (
      this.codeLanguageService.validateCompileAndRunOptions(manager.language, manager.compileAndRunOptions).length > 0
    )
      throw ["INVALID_MANAGER_COMPILE_AND_RUN_OPTIONS"];
    if (!Object.values(CodeLanguage).includes(manager.language)) throw ["INVALID_MANAGER_LANGUAGE"];
    if (!testData.some(file => file.filename === manager.filename)) throw ["NO_SUCH_MANAGER_FILE", manager.filename];

    const managerTimeLimit = manager.timeLimit == null ? judgeInfo.timeLimit : manager.timeLimit;
    if (!Number.isSafeInteger(managerTimeLimit) || managerTimeLimit <= 0) throw ["INVALID_TIME_LIMIT_MANAGER"];
    if (hardTimeLimit != null && managerTimeLimit > hardTimeLimit)
      throw ["TIME_LIMIT_TOO_LARGE_MANAGER", managerTimeLimit];

    const managerMemoryLimit = manager.memoryLimit == null ? judgeInfo.memoryLimit : manager.memoryLimit;
    if (!Number.isSafeInteger(managerMemoryLimit) || managerMemoryLimit <= 0) throw ["INVALID_MEMORY_LIMIT_MANAGER"];
    if (hardMemoryLimit != null && managerMemoryLimit > hardMemoryLimit)
      throw ["MEMORY_LIMIT_TOO_LARGE_MANAGER", managerMemoryLimit];

    restrictProperties(manager, ["language", "compileAndRunOptions", "filename", "timeLimit", "memoryLimit"]);

    restrictProperties(judgeInfo, [
      "timeLimit",
      "memoryLimit",
      "fullScore",
      "runSamples",
      "targets",
      "communication",
      "manager",
      "subtasks"
    ]);
  }
  /* eslint-enable no-throw-literal */

  async validateSubmissionContent(submissionContent: SubmissionContentCommunication): Promise<ValidationError[]> {
    const errors = await validate(plainToClass(SubmissionContentCommunication, submissionContent), {
      whitelist: true,
      forbidNonWhitelisted: true
    });
    if (errors.length > 0) return errors;

    const entries = Object.entries(submissionContent.codes || {});
    if (entries.length === 0 || entries.length > MAX_COMMUNICATION_TARGETS) {
      const error = new ValidationError();
      error.property = "codes";
      error.constraints = { invalidCodesCount: "Invalid number of target code files" };
      return [error];
    }

    for (const [targetId, code] of entries) {
      if (!TARGET_ID_REGEX.test(targetId) || typeof code !== "string" || code.length > MAX_CODE_SIZE_PER_TARGET) {
        const error = new ValidationError();
        error.property = `codes.${targetId}`;
        error.constraints = { invalidCode: "Invalid code for communication target" };
        return [error];
      }
    }

    return this.codeLanguageService.validateCompileAndRunOptions(
      submissionContent.language,
      submissionContent.compileAndRunOptions
    );
  }

  // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
  async getCodeLanguageAndAnswerSizeFromSubmissionContentAndFile(submissionContent: SubmissionContentCommunication) {
    const answerSize = Object.values(submissionContent.codes || {}).reduce(
      (sum, code) => sum + Buffer.from(code).length,
      0
    );
    return {
      language: submissionContent.language,
      answerSize
    };
  }

  // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
  getTimeAndMemoryUsedFromFinishedSubmissionProgress(
    submissionProgress: SubmissionProgress<SubmissionTestcaseResultCommunication>
  ) {
    const result = {
      timeUsed: 0,
      memoryUsed: 0
    };

    if (submissionProgress) {
      if (Array.isArray(submissionProgress.subtasks)) {
        for (const subtask of submissionProgress.subtasks) {
          for (const testcase of subtask.testcases) {
            if (!testcase?.testcaseHash) continue;
            result.timeUsed += submissionProgress.testcaseResult[testcase.testcaseHash].time;
            result.memoryUsed = Math.max(
              result.memoryUsed,
              submissionProgress.testcaseResult[testcase.testcaseHash].memory
            );
          }
        }
      }
    }

    return result;
  }
}
