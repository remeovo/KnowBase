import { WikiReleaseImpactStore } from '../wiki/wiki-release-impact.store';
import { DeliveryModule } from '../delivery/delivery.module';
import { DocumentReleaseStore } from './document-release.store';
import { VectorRouteStore } from './vector-route.store';
import { VectorGenerationProofStore } from './vector-generation-proof.store';
import { Module } from '@nestjs/common';
import { IndexGenerationStore } from './index-generation.store';
import { IndexBuildService } from './index-build.service';
import { GenerationRetentionStore } from './generation-retention.store';
import { IndexBuildProgressStore } from './index-build-progress.store';

@Module({
  imports: [DeliveryModule],
  providers: [
    VectorRouteStore,
    VectorGenerationProofStore,
    IndexGenerationStore,
    DocumentReleaseStore,
    WikiReleaseImpactStore,
    IndexBuildService,
    GenerationRetentionStore,
    IndexBuildProgressStore,
  ],
  exports: [
    VectorRouteStore,
    VectorGenerationProofStore,
    IndexGenerationStore,
    DocumentReleaseStore,
    WikiReleaseImpactStore,
    IndexBuildService,
    GenerationRetentionStore,
    IndexBuildProgressStore,
  ],
})
export class IndexingModule {}
