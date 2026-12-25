import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import type { SourceReference } from '../rag/source-reference';

export const maxWikiSections = 8;
const maxWikiRevision = 2147483647;

class WikiSourceReferenceDto implements SourceReference {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  version!: number;

  @IsUUID()
  contentId!: string;

  @IsUUID()
  generation!: string;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  chunkIndex!: number;
}

export class WikiCitationDto {
  @IsUUID()
  documentId!: string;

  @IsObject()
  @ValidateNested()
  @Type(() => WikiSourceReferenceDto)
  reference!: WikiSourceReferenceDto;
}

class WikiSectionTextDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 100)
  heading!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 2000)
  text!: string;
}

class WikiSectionDto extends WikiSectionTextDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => WikiCitationDto)
  citations!: WikiCitationDto[];
}

export class EditWikiSectionDto extends WikiSectionTextDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(maxWikiSections * maxWikiRevision)
  sectionId?: number;
}

export type WikiStoredSection = WikiSectionDto & { sectionId?: number };

class WikiTitleDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 140)
  title!: string;
}

export class WikiDraftDto extends WikiTitleDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(maxWikiSections)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => WikiSectionDto)
  sections!: WikiSectionDto[];
}

export class GenerateWikiDraftDto extends WikiTitleDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => WikiCitationDto)
  sources!: WikiCitationDto[];
}

export class RebuildWikiDraftDto extends GenerateWikiDraftDto {
  @IsInt()
  @Min(1)
  @Max(maxWikiRevision)
  stateVersion!: number;

  @IsBoolean()
  replaceDraft = false;
}

export class ListWikiPagesDto {
  @IsIn(['published', 'draft'])
  status: 'published' | 'draft' = 'published';

  @IsIn(['all', 'unfiled'])
  scope: 'all' | 'unfiled' = 'all';

  @IsOptional()
  @IsUUID()
  before?: string;
}

export class ReadWikiPageDto {
  @IsIn(['published', 'draft', 'default'])
  view: 'published' | 'draft' | 'default' = 'default';
}

export class WikiStateDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  stateVersion!: number;
}

export class RestoreWikiRevisionDto extends WikiStateDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  revision!: number;
}

export class EditWikiDraftDto extends WikiStateDto implements WikiTitleDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 140)
  title!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(maxWikiSections)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => EditWikiSectionDto)
  sections!: EditWikiSectionDto[];

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(6)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  addRelatedPageIds?: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(6)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  removeRelatedPageIds?: string[];
}

export class ListWikiRevisionsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  before?: number;
}
