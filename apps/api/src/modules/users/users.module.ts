import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { UserService } from './user.service';
import { UsersController } from './users.controller';
import { UserAdminService } from './user-admin.service';

import { OrganizationAdminGuard } from '../workspaces/organization-admin.guard';
import { OrganizationController } from './organization/organization.controller';
import { MemberAccessService } from './organization/member-access.service';
import { TeamDirectoryService } from './organization/team-directory.service';

@Module({
  imports: [TypeOrmModule.forFeature([User])],
  controllers: [UsersController, OrganizationController],
  providers: [
    UserService,
    UserAdminService,
    MemberAccessService,
    TeamDirectoryService,
    OrganizationAdminGuard,
  ],
  exports: [UserService, MemberAccessService],
})
export class UsersModule {}
