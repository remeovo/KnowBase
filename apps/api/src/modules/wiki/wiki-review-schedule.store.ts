import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../auth/auth.types';
import { DocumentAccessService } from '../authorization/document-access.service';
import { wikiPageSourceScope } from './wiki-page-source-scope';
import { wikiSourceReviewCandidates } from './wiki-source-review.query';

export interface WikiReviewSchedule {
  dueOn: string | null;
  scheduleVersion: number;
  reviewedRevision: number | null;
  reviewedAt: Date | null;
}

export interface WikiDueReviewCursor {
  pageId: string;
  dueOn: string;
}

export interface WikiDueReviewCandidate extends WikiDueReviewCursor {
  revision: number;
  stateVersion: number;
}

type ReviewScheduleChange = { dueOn: string | null } | { reviewedBy: string };

const scheduleFields = `due_on::text AS "dueOn", schedule_version AS "scheduleVersion",
  reviewed_revision AS "reviewedRevision", reviewed_at AS "reviewedAt"`;

@Injectable()
export class WikiReviewScheduleStore {
  constructor(
    private readonly db: DataSource,
    private readonly access: DocumentAccessService,
  ) {}

  async find(pageId: string): Promise<WikiReviewSchedule> {
    const [schedule]: WikiReviewSchedule[] = await this.db.query(
      `SELECT ${scheduleFields} FROM kh_wiki_review_schedule WHERE page_id = $1`,
      [pageId],
    );
    return (
      schedule ?? {
        dueOn: null,
        scheduleVersion: 0,
        reviewedRevision: null,
        reviewedAt: null,
      }
    );
  }

  async due(
    user: AuthUser,
    today: string,
    limit: number,
    after?: WikiDueReviewCursor,
  ): Promise<WikiDueReviewCandidate[]> {
    const { clause, params } = wikiPageSourceScope(this.db, this.access, user);
    const start = params.length + 1;
    return this.db.query(
      `SELECT page.id AS "pageId", page.state_version AS "stateVersion", snapshot.revision, schedule.due_on::text AS "dueOn"
       ${wikiSourceReviewCandidates}
       JOIN kh_wiki_review_schedule schedule ON schedule.page_id = page.id
       WHERE ${clause} AND pointer.view = 'published'
         AND review.reasons IS NULL AND review."sourceIds" IS NOT NULL
         AND schedule.due_on <= $${start}::date
         AND ($${start + 1}::date IS NULL OR (schedule.due_on, page.id) > ($${start + 1}, $${start + 2}::uuid))
       ORDER BY schedule.due_on, page.id LIMIT $${start + 3}`,
      [...params, today, after?.dueOn ?? null, after?.pageId ?? null, limit],
    );
  }

  async change(
    pageId: string,
    stateVersion: number,
    scheduleVersion: number,
    change: ReviewScheduleChange,
  ): Promise<WikiReviewSchedule | undefined> {
    return this.db.transaction(async (tx) => {
      const [page]: { revision: number }[] = await tx.query(
        `SELECT published_revision AS revision FROM kh_wiki_page WHERE id = $1
         AND state_version = $2 AND published_revision IS NOT NULL FOR UPDATE`,
        [pageId, stateVersion],
      );
      if (!page) return;
      const [existing]: { scheduleVersion: number; dueOn: string | null }[] =
        await tx.query(
          `SELECT schedule_version AS "scheduleVersion", due_on::text AS "dueOn"
         FROM kh_wiki_review_schedule WHERE page_id = $1`,
          [pageId],
        );
      if ((existing?.scheduleVersion ?? 0) !== scheduleVersion) return;

      if ('dueOn' in change) {
        const [schedule]: WikiReviewSchedule[] = await tx.query(
          `INSERT INTO kh_wiki_review_schedule (page_id, due_on, schedule_version) VALUES ($1, $2, 1)
           ON CONFLICT (page_id) DO UPDATE SET due_on = EXCLUDED.due_on,
             schedule_version = kh_wiki_review_schedule.schedule_version + 1 RETURNING ${scheduleFields}`,
          [pageId, change.dueOn],
        );
        return schedule;
      }
      if (!existing?.dueOn) return;
      const [rows]: [WikiReviewSchedule[], number] = await tx.query(
        `UPDATE kh_wiki_review_schedule SET due_on = NULL, schedule_version = schedule_version + 1,
          reviewed_revision = $2, reviewed_by = $3, reviewed_at = statement_timestamp()
         WHERE page_id = $1 RETURNING ${scheduleFields}`,
        [pageId, page.revision, change.reviewedBy],
      );
      return rows[0];
    });
  }
}
