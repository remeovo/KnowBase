import { WorkspacesModule } from '../workspaces/workspaces.module';
import { AnswerFeedbackModule } from '../answer-feedback/answer-feedback.module';
import { DocumentsModule } from '../documents/documents.module';
import { IndexingModule } from '../indexing/indexing.module';
import { AnswerDecisionService } from './decision/answer-decision.service';
import { AnswerReadinessService } from './decision/answer-readiness.service';
import { AnswerDecisionFlowService } from './decision/answer-decision-flow.service';
import { RagModule } from '../rag/rag.module';
import { AnswerParentContextService } from './answer-parent-context.service';
import { AnswerSourceAccessService } from './answer-source-access.service';
import { AnswerSourceAccessStore } from './answer-source-access.store';
import { AuthorizationModule } from '../authorization/authorization.module';
import { Module } from '@nestjs/common';
import { SearchModule } from '../search/search.module';
import { AnswerCitationService } from './answer-citation.service';
import { AnswerController } from './answer.controller';
import { AnswerPromptService } from './answer-prompt.service';
import { AnswerService } from './answer.service';
import { ChatModelService } from './chat-model.service';
import { AnswerContextService } from './answer-context.service';
import { AnswerGenerationService } from './answer-generation.service';
import { ObservabilityModule } from '../observability/observability.module';
import { KnowledgeGraphModule } from '../graph/knowledge-graph.module';
import { AnswerRetrievalService } from './answer-retrieval.service';
import { GraphIntentService } from './graph-intent.service';
import { AnswerRequestBudgetService } from './answer-request-budget.service';
import { AnswerQueryRefinementService } from './answer-query-refinement.service';
import { AnswerDirectedContextService } from './answer-directed-context.service';

@Module({
  imports: [
    AnswerFeedbackModule,
    WorkspacesModule,
    DocumentsModule,
    IndexingModule,
    SearchModule,
    RagModule,
    ObservabilityModule,
    KnowledgeGraphModule,
    AuthorizationModule,
  ],
  controllers: [AnswerController],
  providers: [
    AnswerDecisionService,
    AnswerReadinessService,
    AnswerDecisionFlowService,
    AnswerSourceAccessService,
    AnswerSourceAccessStore,
    AnswerCitationService,
    AnswerPromptService,
    AnswerService,
    AnswerRequestBudgetService,
    AnswerContextService,
    AnswerParentContextService,
    AnswerDirectedContextService,
    AnswerGenerationService,
    AnswerQueryRefinementService,
    AnswerRetrievalService,
    GraphIntentService,
    ChatModelService,
    {
      provide: 'CHAT_MODEL_PROVIDER',
      useExisting: ChatModelService,
    },
  ],
  exports: [AnswerService, ChatModelService, AnswerRequestBudgetService],
})
export class AnswerModule {}
