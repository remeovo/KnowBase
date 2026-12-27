import { LEGACY_WORKSPACE_ID } from '../workspaces/workspace-context';
import { OutboxStore } from '../delivery/outbox.store';
import { MESSAGE_ROUTING_KEYS } from '../message-queue/message-queue.constants';
import type { WikiReleaseDraftMessage } from '../wiki/wiki-release-selection';
import { VectorGenerationProofStore } from './vector-generation-proof.store';
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { GenerationRetentionStore } from './generation-retention.store';
import { DataSource, EntityManager } from 'typeorm';
import type { PublishedDocumentVersion } from '../authorization/document-version-scope';
import {
  Document,
  DocumentStatus,
} from '../documents/entities/document.entity';

import {
  DocumentReleaseStore,
  IndexDocument,
  isBuildableRelease,
  RELEASE_PIPELINES,
  releaseBuild,
  releaseTarget,
} from './document-release.store';

export type IndexPipeline = 'search' | 'rag' | 'kg';

@Injectable()
export class IndexGenerationStore {
  constructor(
    private readonly source: DataSource,
    @Optional() private readonly retention?: GenerationRetentionStore,
    @Optional() private readonly vectorProofs?: VectorGenerationProofStore,
    @Optional() private readonly releases?: DocumentReleaseStore,
    @Optional() private readonly outbox?: OutboxStore,
  ) {}

  async capture(
    id: string,
    version: number,
    releaseContentId?: string,
  ): Promise<IndexDocument | null> {
    if (!Number.isSafeInteger(version) || version <= 0)
      throw new BadRequestException(
        'index task requires a positive integer version',
      );
    const document = await this.source
      .getRepository(Document)
      .findOneBy({ id });
    if (!document || document.status !== DocumentStatus.PUBLISHED) return null;
    if (!releaseContentId)
      return document.version === version ? document : null;
    const release = await this.releases?.find(id);
    return isBuildableRelease(document, release, releaseContentId) &&
      version === document.version + 1
      ? releaseTarget(document, release)
      : null;
  }

  async activate(
    document: IndexDocument,
    pipeline: IndexPipeline,
    generation: string,
    onActivated?: (manager: EntityManager) => Promise<void>,
  ): Promise<boolean> {
    return this.source.transaction(async (manager) => {
      // All document revisions, deletion and activation serialize on this row.
      const current = await manager.findOne(Document, {
        where: { id: document.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!current) return false;
      if (document[releaseBuild])
        return this.completeRelease(
          manager,
          current,
          document,
          pipeline,
          generation,
        );
      if (
        current.status !== DocumentStatus.PUBLISHED ||
        current.version !== document.version ||
        current.contentId !== document.contentId
      )
        return false;
      if (pipeline === 'rag')
        await this.verifyVector(manager, document, generation);
      const activated = await this.writeHead(
        manager,
        document,
        pipeline,
        generation,
      );
      if (activated) await onActivated?.(manager);
      return activated;
    });
  }

  private async completeRelease(
    manager: EntityManager,
    current: Document,
    target: Document,
    pipeline: IndexPipeline,
    generation: string,
  ) {
    const release = await this.releases?.find(current.id, manager);
    if (
      !this.releases ||
      !isBuildableRelease(current, release, target.contentId) ||
      target.version !== current.version + 1
    )
      return false;

    await this.releases.stage(manager, release, pipeline, generation);
    if (
      !release.search_generation ||
      !release.rag_generation ||
      !release.kg_generation
    )
      return true;

    // The vector route can change while the other workers are building.
    await this.verifyVector(manager, target, release.rag_generation);
    for (const route of RELEASE_PIPELINES) {
      const activated = await this.writeHead(
        manager,
        target,
        route,
        release[`${route}_generation`]!,
      );
      if (!activated)
        throw new Error('Document release generation is no longer eligible');
    }
    const previousContentId = current.contentId;
    current.version = target.version;
    current.contentId = target.contentId;
    current.submittedAt = release.submitted_at;
    current.reviewedAt = release.reviewed_at;
    current.reviewedBy = release.reviewed_by;
    await manager.save(Document, current);
    for (const selection of release.wiki_drafts ?? []) {
      if (!this.outbox || !release.reviewed_by)
        throw new Error('Missing release draft dispatch context');
      const task: WikiReleaseDraftMessage = {
        type: 'WIKI_RELEASE_DRAFT',
        workspaceId: current.workspaceId ?? LEGACY_WORKSPACE_ID,
        reviewerId: release.reviewed_by,
        documentId: current.id,
        contentId: target.contentId,
        version: target.version,
        previousContentId,
        selection,
      };
      await this.outbox.enqueue(
        manager,
        MESSAGE_ROUTING_KEYS.WIKI_RELEASE_DRAFT,
        task,
      );
    }
    await this.releases.remove(manager, current.id);
    return true;
  }

  private async verifyVector(
    manager: EntityManager,
    document: Document,
    generation: string,
  ) {
    await this.vectorProofs?.activation(manager, {
      documentId: document.id,
      version: document.version,
      contentId: document.contentId,
      generation,
    });
  }

  private async writeHead(
    manager: EntityManager,
    document: Document,
    pipeline: IndexPipeline,
    generation: string,
  ) {
    const rows = await manager.query(
      `INSERT INTO kh_index_head (document_id, pipeline, generation, version)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (document_id, pipeline) DO UPDATE
       SET generation = EXCLUDED.generation, version = EXCLUDED.version, updated_at = clock_timestamp()
       WHERE NOT kh_index_head.deleted AND kh_index_head.version <= EXCLUDED.version
       RETURNING generation`,
      [document.id, pipeline, generation, document.version],
    );
    if (rows.length === 1)
      await this.retention?.activated(
        manager,
        document.id,
        pipeline,
        generation,
      );
    return rows.length === 1;
  }

  async active(
    pipeline: IndexPipeline,
    allowedIds?: string[],
    allowedVersions?: readonly PublishedDocumentVersion[],
  ): Promise<string[]> {
    if (allowedIds?.length === 0 || allowedVersions?.length === 0) return [];
    const parameters: unknown[] = [pipeline];
    const filters: string[] = [];
    if (allowedIds) {
      parameters.push(allowedIds);
      filters.push(`AND d.id = ANY($${parameters.length}::uuid[])`);
    }
    if (allowedVersions) {
      parameters.push(JSON.stringify(allowedVersions));
      // A previously visible ID cannot authorize a later private revision.
      // Filter before the external query so pagination counts remain scoped too.
      filters.push(`AND EXISTS (
        SELECT 1 FROM jsonb_to_recordset($${parameters.length}::jsonb)
          AS authorized("documentId" uuid, version integer)
        WHERE authorized."documentId" = h.document_id AND authorized.version = h.version
      )`);
    }
    const rows: { generation: string }[] = await this.source.query(
      `SELECT h.generation FROM kh_index_head h JOIN kh_document d ON d.id = h.document_id
       WHERE h.pipeline = $1 AND NOT h.deleted AND h.generation IS NOT NULL
         AND d.status = 'PUBLISHED' AND d.version = h.version
         ${filters.join('\n')}`,
      parameters,
    );
    return rows.map((row) => row.generation);
  }

  async tombstone(
    manager: EntityManager,
    id: string,
    version: number,
  ): Promise<void> {
    await this.releases?.discard(manager, id);
    await this.retention?.deleted(manager, id);
    for (const pipeline of ['search', 'rag', 'kg']) {
      await manager.query(
        `INSERT INTO kh_index_head (document_id, pipeline, version, deleted)
         VALUES ($1, $2, $3, TRUE)
         ON CONFLICT (document_id, pipeline) DO UPDATE
         SET generation = NULL, deleted = TRUE, version = EXCLUDED.version, updated_at = clock_timestamp()`,
        [id, pipeline, version],
      );
    }
  }

  async isDeleted(id: string, pipeline: IndexPipeline): Promise<boolean> {
    const rows = await this.source.query(
      `SELECT 1 FROM kh_index_head h WHERE h.document_id = $1 AND h.pipeline = $2 AND h.deleted
       AND NOT EXISTS (SELECT 1 FROM kh_document d WHERE d.id = h.document_id)`,
      [id, pipeline],
    );
    return rows.length > 0;
  }
}
