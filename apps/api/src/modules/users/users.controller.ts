import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { OrganizationAdminGuard } from '../workspaces/organization-admin.guard';
import { CreateUserDto } from './dto/create-user.dto';
import { UserAdminService } from './user-admin.service';

@Controller('users')
@UseGuards(OrganizationAdminGuard)
export class UsersController {
  constructor(private readonly users: UserAdminService) {}

  @Get()
  list(@CurrentUser() actor: AuthUser) {
    return this.users.list(actor);
  }

  @Post()
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreateUserDto) {
    return this.users.create(actor, dto);
  }
}
