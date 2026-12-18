import { IsString, IsObject, IsBoolean, IsOptional, IsEnum } from "class-validator";

import { SubmissionContent } from "../../../submission/submission-content.interface";
import { CodeLanguage } from "../../../code-language/code-language.type";

export class SubmissionContentCommunication implements SubmissionContent {
  @IsString()
  @IsEnum(CodeLanguage)
  language: CodeLanguage;

  @IsObject()
  codes: Record<string, string>;

  @IsObject()
  compileAndRunOptions: unknown;

  @IsBoolean()
  @IsOptional()
  skipSamples?: boolean;
}
