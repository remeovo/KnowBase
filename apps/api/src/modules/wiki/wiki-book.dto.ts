import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class WikiBookCursorDto {
  @IsOptional()
  @IsUUID()
  before?: string;
}

export class WikiBookSearchDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.normalize('NFKC').trim() : value,
  )
  @IsString()
  @Length(1, 80)
  q!: string;
}

export class SaveWikiBookDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 140)
  title!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  description!: string;

  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((id: unknown) =>
          typeof id === 'string' ? id.toLowerCase() : id,
        )
      : value,
  )
  @IsArray()
  @ArrayMaxSize(16)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  pageIds!: string[];
}

export class UpdateWikiBookDto extends SaveWikiBookDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  structureVersion!: number;
}
