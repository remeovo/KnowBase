import {
  IsDateString,
  IsInt,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { WikiStateDto } from './wiki-draft.dto';

const calendarDate = /^(?!0000)\d{4}-\d{2}-\d{2}$/u;

export class WikiReviewScheduleVersionDto extends WikiStateDto {
  @IsInt()
  @Min(0)
  @Max(2147483647)
  scheduleVersion!: number;
}

export class SaveWikiReviewScheduleDto extends WikiReviewScheduleVersionDto {
  @ValidateIf((_, value) => value !== null)
  @Matches(calendarDate)
  @IsDateString({ strict: true })
  dueOn!: string | null;
}

export class WikiDueReviewCursorDto {
  @ValidateIf(
    (query: WikiDueReviewCursorDto) =>
      query.afterId !== undefined || query.afterDate !== undefined,
  )
  @IsUUID()
  afterId?: string;

  @ValidateIf(
    (query: WikiDueReviewCursorDto) =>
      query.afterId !== undefined || query.afterDate !== undefined,
  )
  @Matches(calendarDate)
  @IsDateString({ strict: true })
  afterDate?: string;
}
