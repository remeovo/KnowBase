import { Type } from 'class-transformer';
import { maxWikiReleaseSelections } from '../../wiki/wiki-release-selection';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class SaveDocumentReleaseDto {
  @IsString()
  @IsNotEmpty()
  markdown!: string;

  @IsInt()
  @Min(1)
  baseVersion!: number;

  @IsOptional()
  @IsUUID()
  contentId?: string;
}

export class DocumentReleaseIdentityDto {
  @IsUUID()
  contentId!: string;
}

class WikiReleaseSelectionDto {
  @IsUUID()
  pageId!: string;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  revision!: number;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  stateVersion!: number;
}

export class ReviewDocumentReleaseDto extends DocumentReleaseIdentityDto {
  @IsBoolean()
  approved!: boolean;

  @IsOptional()
  @IsString()
  reason?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(maxWikiReleaseSelections)
  @ArrayUnique((item) =>
    typeof item?.pageId === 'string' ? item.pageId.toLowerCase() : item,
  )
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => WikiReleaseSelectionDto)
  wikiDrafts?: WikiReleaseSelectionDto[];
}

export class WithdrawDocumentDto {
  @IsInt()
  @Min(1)
  version!: number;
}
