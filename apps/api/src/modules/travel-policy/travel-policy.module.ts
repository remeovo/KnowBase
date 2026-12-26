import { Module } from '@nestjs/common';
import { AuthorizationModule } from '../authorization/authorization.module';
import { RagModule } from '../rag/rag.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { TravelPolicyController } from './travel-policy.controller';
import { TravelPolicyService } from './travel-policy.service';
import { TravelPolicySources } from './travel-policy-sources';
import { TravelPolicyStore } from './travel-policy.store';

@Module({
  imports: [AuthorizationModule, RagModule, WorkspacesModule],
  controllers: [TravelPolicyController],
  providers: [TravelPolicyService, TravelPolicySources, TravelPolicyStore],
})
export class TravelPolicyModule {}
