import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Min,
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

export class ReviewDocumentReleaseDto extends DocumentReleaseIdentityDto {
  @IsBoolean()
  approved!: boolean;

  @IsOptional()
  @IsString()
  reason?: string;
}

export class WithdrawDocumentDto {
  @IsInt()
  @Min(1)
  version!: number;
}
