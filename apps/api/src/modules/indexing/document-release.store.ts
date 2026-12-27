import type { WikiReleaseSelection } from '../wiki/wiki-release-selection';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  Document,
  DocumentStatus,
} from '../documents/entities/document.entity';
import type { IndexPipeline } from './index-generation.store';

export const RELEASE_PIPELINES = ['search', 'rag', 'kg'] as const;
export const releaseBuild = Symbol('document release build');
export type IndexDocument = Document & { [releaseBuild]?: true };

type ReleaseState = 'DRAFT' | 'PENDING_REVIEW' | 'REJECTED' | 'BUILDING';
export interface DocumentRelease {
  document_id: string;
  base_version: number;
  content_id: string;
  state: ReleaseState;
  submitted_at: Date | null;
  reviewed_at: Date | null;
  reviewed_by: string | null;
  rejection_reason: string | null;
  search_generation: string | null;
  rag_generation: string | null;
  kg_generation: string | null;
  wiki_drafts: WikiReleaseSelection[];
}

@Injectable()
export class DocumentReleaseStore {
  constructor(private readonly source: DataSource) {}

  async find(id: string, db: EntityManager = this.source.manager) {
    const [release] = await db.query<DocumentRelease[]>(
      'SELECT * FROM kh_document_release WHERE document_id=$1',
      [id],
    );
    return release;
  }

  pending(workspaceId: string) {
    return this.source.query<
      { id: string; title: string; version: number; submittedAt: Date }[]
    >(
      `SELECT d.id, d.title, r.base_version + 1 AS version, r.submitted_at AS "submittedAt"
       FROM kh_document_release r JOIN kh_document d ON d.id=r.document_id
       WHERE d.workspace_id=$1 AND d.status='PUBLISHED' AND d.version=r.base_version
         AND r.state='PENDING_REVIEW' ORDER BY r.submitted_at, d.id LIMIT 100`,
      [workspaceId],
    );
  }

  async insertDraft(
    manager: EntityManager,
    document: Document,
    contentId: string,
  ) {
    await manager.query(
      `INSERT INTO kh_document_release (document_id,base_version,content_id,state)
       VALUES ($1,$2,$3,'DRAFT')`,
      [document.id, document.version, contentId],
    );
  }

  async submit(manager: EntityManager, id: string) {
    await manager.query(
      `UPDATE kh_document_release SET state='PENDING_REVIEW', submitted_at=clock_timestamp(),
       reviewed_at=NULL, reviewed_by=NULL, rejection_reason=NULL WHERE document_id=$1`,
      [id],
    );
  }

  async review(
    manager: EntityManager,
    id: string,
    reviewer: string,
    reason: string | null,
    selections: readonly WikiReleaseSelection[],
  ) {
    await manager.query(
      `UPDATE kh_document_release SET state=$2, reviewed_at=clock_timestamp(),
       reviewed_by=$3, rejection_reason=$4, wiki_drafts=$5::jsonb WHERE document_id=$1`,
      [
        id,
        reason === null ? 'BUILDING' : 'REJECTED',
        reviewer,
        reason,
        JSON.stringify(selections),
      ],
    );
  }

  async stage(
    manager: EntityManager,
    release: DocumentRelease,
    pipeline: IndexPipeline,
    generation: string,
  ) {
    const previous = release[`${pipeline}_generation`];
    if (previous && previous !== generation)
      await this.retire(manager, release.document_id, pipeline, previous);
    await manager.query(
      `UPDATE kh_document_release SET ${pipeline}_generation=$2 WHERE document_id=$1`,
      [release.document_id, generation],
    );
    release[`${pipeline}_generation`] = generation;
  }

  async discard(manager: EntityManager, id: string) {
    const release = await this.find(id, manager);
    if (!release) return;
    for (const pipeline of RELEASE_PIPELINES) {
      const generation = release[`${pipeline}_generation`];
      if (generation) await this.retire(manager, id, pipeline, generation);
    }
    await this.remove(manager, id);
  }

  async remove(manager: EntityManager, id: string) {
    await manager.query(
      'DELETE FROM kh_document_release WHERE document_id=$1',
      [id],
    );
  }

  private async retire(
    manager: EntityManager,
    id: string,
    pipeline: IndexPipeline,
    generation: string,
  ) {
    await manager.query(
      `INSERT INTO kh_index_generation_retention (generation,document_id,pipeline,retired_at)
       VALUES ($1,$2,$3,clock_timestamp()) ON CONFLICT DO NOTHING`,
      [generation, id, pipeline],
    );
  }
}

export function releaseTarget(
  document: Document,
  release: DocumentRelease,
): IndexDocument {
  return {
    ...document,
    version: release.base_version + 1,
    contentId: release.content_id,
    submittedAt: release.submitted_at,
    reviewedAt: release.reviewed_at,
    reviewedBy: release.reviewed_by,
    [releaseBuild]: true,
  };
}

export function isBuildableRelease(
  document: Document,
  release: DocumentRelease | undefined,
  contentId: string,
): release is DocumentRelease {
  return (
    document.status === DocumentStatus.PUBLISHED &&
    release?.state === 'BUILDING' &&
    release.base_version === document.version &&
    release.content_id === contentId
  );
}
