import { IsBoolean, IsInt, IsString, Max, Min } from 'class-validator';

export class SaveEvaluationDraftDto {
  @IsInt()
  @Min(0)
  @Max(2147483646)
  revision!: number;

  @IsString()
  content!: string;
}

export class SetEvaluationMaintainerDto {
  @IsBoolean()
  enabled!: boolean;
}
