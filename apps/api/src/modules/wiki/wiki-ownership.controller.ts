import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { Roles } from '../common/auth/auth.decorators';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { UserRole } from '../users/entities/user.entity';
import { TransferWikiOwnershipDto } from './wiki-ownership.dto';
import { WikiOwnershipService } from './wiki-ownership.service';
import type { WikiOwner } from './wiki-ownership.store';

@Controller('wiki/pages/:id/ownership')
@Roles(UserRole.ADMIN)
export class WikiOwnershipController {
  constructor(private readonly ownership: WikiOwnershipService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<WikiOwner> {
    return this.ownership.get(id, user);
  }

  @Post()
  transfer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: TransferWikiOwnershipDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.ownership.transfer(id, input, user);
  }
}
