import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  FeedbackCategory,
  FeedbackCause,
  FeedbackStatus,
} from './answer-feedback.types';

export class FeedbackAnswerDto {
  @IsString()
  @MaxLength(12000)
  @MinLength(1)
  receipt!: string;

  @IsString()
  @MaxLength(1000)
  @Matches(/\S/)
  question!: string;
}

export class CreateFeedbackDto extends FeedbackAnswerDto {
  @IsEnum(FeedbackCategory)
  category!: FeedbackCategory;

  @IsOptional()
  @IsString()
  @Matches(/^S[1-9]\d{0,2}$/)
  sourceId?: string;

  @IsString()
  @MaxLength(2000)
  @Matches(/\S/)
  note!: string;
}

export class FeedbackQueueDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  offset = 0;

  @IsOptional()
  @IsEnum(FeedbackStatus)
  status?: FeedbackStatus;
}

export class DiagnoseFeedbackDto {
  @IsInt()
  @Min(1)
  revision!: number;

  @IsEnum(FeedbackCause)
  cause!: FeedbackCause;

  @IsString()
  @MaxLength(2000)
  @Matches(/\S/)
  repair!: string;
}

export class VerifyFeedbackDto {
  @IsInt()
  @Min(1)
  revision!: number;

  @IsString()
  @MaxLength(12000)
  @MinLength(1)
  receipt!: string;

  @IsString()
  @MaxLength(2000)
  @Matches(/\S/)
  note!: string;
}
