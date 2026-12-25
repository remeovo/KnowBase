import {
  IsIn,
  IsInt,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

class RegressionExportEvidenceDto {
  @IsInt()
  @Min(1)
  revision!: number;

  @IsString()
  @Matches(/^[a-z][a-z0-9-]{2,59}$/)
  slug!: string;

  @IsString()
  @MaxLength(1000)
  @Matches(/\S/)
  question!: string;

  @IsString()
  @MaxLength(1500)
  @Matches(/\S/)
  currentExcerpt!: string;

  @IsString()
  @MaxLength(300)
  @Matches(/\S/)
  quote!: string;

  @IsString()
  @MaxLength(600)
  @Matches(/\S/)
  expectedAnswer!: string;
}

export class RegressionCaseExportDto extends RegressionExportEvidenceDto {
  @IsString()
  @MaxLength(1500)
  @Matches(/\S/)
  previousExcerpt!: string;

  @IsIn(['PUBLIC', 'TEAM'])
  visibility!: 'PUBLIC' | 'TEAM';
}

export class PermissionRegressionExportDto extends RegressionExportEvidenceDto {}
