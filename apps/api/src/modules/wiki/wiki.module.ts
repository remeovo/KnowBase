import { WikiReleaseDraftConsumer } from './wiki-release-draft.consumer';
import { WikiReleaseDraftService } from './wiki-release-draft.service';
import { MessageQueueModule } from '../message-queue/message-queue.module';
import { Module } from '@nestjs/common';
import { AnswerModule } from '../answer/answer.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { RagModule } from '../rag/rag.module';
import { WikiBookController } from './wiki-book.controller';
import { WikiBookSearch } from './wiki-book-search';
import { WikiBookService } from './wiki-book.service';
import { WikiBookStore } from './wiki-book.store';
import { WikiDraftComposer } from './wiki-draft-composer';
import { WikiGenerationService } from './wiki-generation.service';
import { WikiOwnershipController } from './wiki-ownership.controller';
import { WikiOwnershipService } from './wiki-ownership.service';
import { WikiOwnershipStore } from './wiki-ownership.store';
import { WikiPageController } from './wiki-page.controller';
import { WikiPageService } from './wiki-page.service';
import { WikiPageStore } from './wiki-page.store';
import { WikiRebuildService } from './wiki-rebuild.service';
import { WikiReviewScheduleController } from './wiki-review-schedule.controller';
import { WikiReviewScheduleService } from './wiki-review-schedule.service';
import { WikiReviewScheduleStore } from './wiki-review-schedule.store';
import { WikiSourceReviewController } from './wiki-source-review.controller';
import { WikiSourceReviewService } from './wiki-source-review.service';
import { WikiSourceReviewStore } from './wiki-source-review.store';
import { WikiSourcesService } from './wiki-sources.service';
import { WikiVersionService } from './wiki-version.service';
import { WikiReleaseImpactController } from './wiki-release-impact.controller';
import { WikiReleaseImpactService } from './wiki-release-impact.service';
import { IndexingModule } from '../indexing/indexing.module';
import { UsersModule } from '../users/users.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { WikiTelemetryService } from './wiki-telemetry.service';

@Module({
  imports: [
    RagModule,
    AnswerModule,
    AuthorizationModule,
    IndexingModule,
    UsersModule,
    WorkspacesModule,
    MessageQueueModule,
  ],
  controllers: [
    WikiPageController,
    WikiBookController,
    WikiOwnershipController,
    WikiSourceReviewController,
    WikiReviewScheduleController,
    WikiReleaseImpactController,
  ],
  providers: [
    WikiTelemetryService,
    WikiPageService,
    WikiPageStore,
    WikiSourcesService,
    WikiGenerationService,
    WikiDraftComposer,
    WikiRebuildService,
    WikiVersionService,
    WikiBookStore,
    WikiBookSearch,
    WikiBookService,
    WikiOwnershipService,
    WikiOwnershipStore,
    WikiSourceReviewService,
    WikiSourceReviewStore,
    WikiReviewScheduleService,
    WikiReviewScheduleStore,
    WikiReleaseImpactService,
    WikiReleaseDraftService,
    WikiReleaseDraftConsumer,
  ],
})
export class WikiModule {}
