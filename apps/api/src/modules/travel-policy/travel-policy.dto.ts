import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';

const maxInteger = 2147483647;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class TravelPolicyQueryDto {
  @IsOptional()
  @IsString()
  @Length(0, 10)
  date?: string;

  @IsOptional()
  @IsString()
  @Length(0, 80)
  city?: string;

  @IsOptional()
  @IsString()
  @Length(0, 80)
  traveler?: string;

  @IsOptional()
  @IsBoolean()
  approval?: boolean;
}

export class TravelPolicyRevisionDto {
  @IsInt()
  @Min(1)
  @Max(maxInteger)
  revision!: number;
}

export class ApprovedTravelPolicyDto {
  @IsUUID()
  documentId!: string;

  @IsInt()
  @Min(1)
  @Max(maxInteger)
  version!: number;

  @IsUUID()
  contentId!: string;

  @IsUUID()
  generation!: string;

  @IsInt()
  @Min(0)
  @Max(maxInteger)
  chunkIndex!: number;

  @Transform(trim)
  @IsString()
  @Length(1, 1000)
  quote!: string;

  @IsString()
  @Length(1, 80)
  city!: string;

  @IsString()
  @Length(1, 80)
  traveler!: string;

  @IsString()
  @Length(10, 10)
  startsOn!: string;

  @IsOptional()
  @IsString()
  @Length(10, 10)
  endsBefore?: string;

  @IsInt()
  @Min(0)
  @Max(maxInteger)
  amountFen!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(maxInteger)
  approvedAmountFen?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(maxInteger)
  revision?: number;
}

export class TravelPolicyListDto {
  @IsOptional()
  @IsUUID()
  after?: string;
}
