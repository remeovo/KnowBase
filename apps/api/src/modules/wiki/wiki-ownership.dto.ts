import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';
import { WikiStateDto } from './wiki-draft.dto';

export class TransferWikiOwnershipDto extends WikiStateDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 128)
  username!: string;
}
