import { ApiProperty } from "@nestjs/swagger";

import { SubmissionMetaDto } from "./submission-meta.dto";

export enum QuerySubmissionStatisticsResponseError {
  NO_SUCH_PROBLEM = "NO_SUCH_PROBLEM",
  PERMISSION_DENIED = "PERMISSION_DENIED",
  TAKE_TOO_MANY = "TAKE_TOO_MANY"
}

export class QuerySubmissionStatisticsResponseDto {
  @ApiProperty()
  error?: QuerySubmissionStatisticsResponseError;

  @ApiProperty({ type: [SubmissionMetaDto] })
  submissions?: SubmissionMetaDto[];

  @ApiProperty()
  count?: number;

  @ApiProperty({ type: "object", additionalProperties: { type: "number" } })
  scores?: Record<string, number>;

  @ApiProperty()
  fullScore?: number;
}
