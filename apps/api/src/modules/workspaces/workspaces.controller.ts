import { Body, Controller, Get, Header, Post, UseGuards } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { SuperAdminGuard } from '../common/auth/super-admin.guard';
import { WorkspaceAccessStore } from './workspace-access.store';
import { WorkspaceAdminService } from './workspace-admin.service';

class CreateOrganizationDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @Matches(/^[^\u0000]+$/u)
  name!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @Matches(/^[^\u0000]+$/u)
  administrator!: string;
}

@Controller('workspaces')
export class WorkspacesController {
  constructor(
    private readonly access: WorkspaceAccessStore,
    private readonly administration: WorkspaceAdminService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentUser() user: AuthUser) {
    await this.access.ensurePersonal(user.id);
    return this.access.list(user.id);
  }

  @Get('organizations')
  @UseGuards(SuperAdminGuard)
  @Header('Cache-Control', 'no-store')
  listOrganizations() {
    return this.administration.list();
  }

  @Post('organizations')
  @UseGuards(SuperAdminGuard)
  create(@Body() input: CreateOrganizationDto) {
    return this.administration.create(input.name, input.administrator);
  }
}
