import { Module } from '@nestjs/common';
import { SuperAdminGuard } from '../common/auth/super-admin.guard';
import { WorkspaceAccessStore } from './workspace-access.store';
import { WorkspaceAdminService } from './workspace-admin.service';
import { WorkspacesController } from './workspaces.controller';

@Module({
  controllers: [WorkspacesController],
  providers: [WorkspaceAccessStore, WorkspaceAdminService, SuperAdminGuard],
  exports: [WorkspaceAccessStore],
})
export class WorkspacesModule {}
