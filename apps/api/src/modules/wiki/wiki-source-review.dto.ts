import { Type } from 'class-transformer';
import { IsInt, IsUUID, Matches, Max, Min, ValidateIf } from 'class-validator';

export class WikiSourceReviewCursorDto {
  @ValidateIf(
    (query: WikiSourceReviewCursorDto) =>
      query.before !== undefined || query.revision !== undefined,
  )
  @IsUUID()
  before?: string;

  @ValidateIf(
    (query: WikiSourceReviewCursorDto) =>
      query.before !== undefined || query.revision !== undefined,
  )
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  revision?: number;
}

export class AcknowledgeWikiSourceReviewDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  revision!: number;

  @Matches(/^[0-9a-f]{64}$/u)
  fingerprint!: string;
}
