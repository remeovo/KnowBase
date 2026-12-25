import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { EvaluationCatalogService } from './evaluation-catalog.service';
import { EvaluationDraftStore } from './evaluation-draft.store';
import { EvaluationGrantsService } from './evaluation-grants.service';
import {
  EvaluationFilesController,
  EvaluationGrantsController,
} from './evaluation.controller';
import { OrganizationAdminGuard } from '../workspaces/organization-admin.guard';
import { EvaluationMaintainerGuard } from './evaluation.guards';

@Module({
  imports: [UsersModule],
  controllers: [EvaluationFilesController, EvaluationGrantsController],
  providers: [
    EvaluationCatalogService,
    EvaluationDraftStore,
    EvaluationGrantsService,
    OrganizationAdminGuard,
    EvaluationMaintainerGuard,
  ],
})
export class EvaluationModule {}
