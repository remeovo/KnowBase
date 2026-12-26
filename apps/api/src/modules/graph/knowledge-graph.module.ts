import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { KnowledgeGraphController } from './knowledge-graph.controller';
import { KnowledgeGraphQueryService } from './knowledge-graph-query.service';
import { DirectedRouteEvidenceService } from './directed-route-evidence.service';
import { GraphRouteLookupService } from './graph-route-lookup.service';
import { GraphDiscoveryService } from './graph-discovery.service';
import { GraphOperationTelemetry } from './graph-operation-telemetry';
import { IndexingModule } from '../indexing/indexing.module';

@Module({
  imports: [DocumentsModule, PipelineModule, IndexingModule],
  controllers: [KnowledgeGraphController],
  providers: [
    KnowledgeGraphQueryService,
    DirectedRouteEvidenceService,
    GraphRouteLookupService,
    GraphDiscoveryService,
    GraphOperationTelemetry,
  ],
  exports: [KnowledgeGraphQueryService, DirectedRouteEvidenceService],
})
export class KnowledgeGraphModule {}
