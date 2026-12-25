import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../auth/auth.types';
import { DocumentAccessService } from '../authorization/document-access.service';
import { wikiPageSourceScope } from './wiki-page-source-scope';
import {
  wikiSourceReviewCandidates,
  wikiSourceReviewFields,
} from './wiki-source-review.query';

export interface WikiSourceReviewCursor {
  pageId: string;
  revision: number;
}

export interface WikiSourceReviewItem extends WikiSourceReviewCursor {
  view: 'draft' | 'published';
  reasons: ('deleted' | 'unpublished' | 'revision_changed' | 'index_changed')[];
  fingerprint: string;
}

export interface WikiSourceReviewCandidate extends WikiSourceReviewItem {
  stateVersion: number;
}

export interface WikiSourceReviewPage {
  items: WikiSourceReviewItem[];
  next: WikiSourceReviewCursor | null;
}

const pageSize = 12;

@Injectable()
export class WikiSourceReviewStore {
  constructor(
    private readonly db: DataSource,
    private readonly access: DocumentAccessService,
  ) {}

  async list(user: AuthUser, before?: WikiSourceReviewCursor) {
    const { clause, params } = wikiPageSourceScope(this.db, this.access, user);
    const start = params.length + 1;
    const rows: WikiSourceReviewCandidate[] = await this.db.query(
      `SELECT ${wikiSourceReviewFields} ${wikiSourceReviewCandidates}
       WHERE ${clause}
         AND ($${start}::uuid IS NULL OR (page.id, snapshot.revision) < ($${start}, $${start + 1}::int))
         AND review.fingerprint IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM kh_wiki_source_review seen WHERE seen.page_id = page.id
             AND seen.revision = snapshot.revision AND seen.fingerprint = review.fingerprint
         )
       ORDER BY page.id DESC, snapshot.revision DESC LIMIT $${start + 2}`,
      [
        ...params,
        before?.pageId ?? null,
        before?.revision ?? null,
        pageSize + 1,
      ],
    );
    const candidates = rows.slice(0, pageSize);
    const cursor = rows.length > pageSize ? candidates.at(-1) : undefined;
    return {
      candidates,
      next: cursor
        ? { pageId: cursor.pageId, revision: cursor.revision }
        : null,
    };
  }

  async find(user: AuthUser, pageId: string, revision: number) {
    const { clause, params } = wikiPageSourceScope(this.db, this.access, user);
    const start = params.length + 1;
    const [candidate]: WikiSourceReviewCandidate[] = await this.db.query(
      `SELECT ${wikiSourceReviewFields} ${wikiSourceReviewCandidates}
       WHERE ${clause} AND page.id = $${start} AND snapshot.revision = $${start + 1}
         AND review.fingerprint IS NOT NULL`,
      [...params, pageId, revision],
    );
    return candidate;
  }

  async acknowledge(candidate: WikiSourceReviewCandidate, operatorId: string) {
    return this.db.transaction(async (tx) => {
      const [page] = await tx.query(
        `SELECT id FROM kh_wiki_page WHERE id = $1 AND state_version = $2
         AND $3 IN (draft_revision, published_revision) FOR UPDATE`,
        [candidate.pageId, candidate.stateVersion, candidate.revision],
      );
      if (!page) return false;
      await tx.query(
        `INSERT INTO kh_wiki_source_review (page_id, revision, fingerprint, operator_id)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [
          candidate.pageId,
          candidate.revision,
          candidate.fingerprint,
          operatorId,
        ],
      );
      return true;
    });
  }
}
