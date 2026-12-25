import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { OrganizationAdminGuard } from '../../workspaces/organization-admin.guard';
import { workspaceId } from '../../workspaces/workspace-context';
import { MemberAccessService } from './member-access.service';
import {
  AddMemberDto,
  CreateTeamDto,
  UpdateMemberAccessDto,
} from './organization.dto';
import { TeamDirectoryService } from './team-directory.service';

@Controller('organization')
@UseGuards(OrganizationAdminGuard)
export class OrganizationController {
  constructor(
    private readonly teams: TeamDirectoryService,
    private readonly members: MemberAccessService,
  ) {}

  @Get('teams')
  @Header('Cache-Control', 'no-store')
  listTeams(@CurrentUser() user: AuthUser) {
    return this.teams.list(workspaceId(user));
  }

  @Post('teams')
  createTeam(@CurrentUser() user: AuthUser, @Body() input: CreateTeamDto) {
    return this.teams.create(user, input.name);
  }

  @Get('members')
  @Header('Cache-Control', 'no-store')
  listMembers(@CurrentUser() user: AuthUser) {
    return this.members.list(workspaceId(user));
  }

  @Post('members')
  addMember(@CurrentUser() user: AuthUser, @Body() input: AddMemberDto) {
    return this.members.add(user, input.username);
  }

  @Patch('members/:id')
  updateMember(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateMemberAccessDto,
  ) {
    return this.members.update(user, id, input);
  }

  @Delete('members/:id')
  @HttpCode(204)
  removeMember(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.members.remove(user, id);
  }
}
