import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  FeedbackStatus,
  type FeedbackCase,
  type FeedbackCause,
} from './answer-feedback.types';

const columns = `id, request_id AS "requestId", source_id AS "sourceId", category,
  question, top_k AS "topK", note, sources, created_at AS "createdAt",
  regression_added_at AS "regressionAddedAt", revision,
  cause, repair, diagnosed_at AS "diagnosedAt", recheck_request_id AS "recheckRequestId",
  recheck_sources AS "recheckSources", verification_note AS "verificationNote", verified_at AS "verifiedAt"`;
const pageSize = 30;
const statusConditions: Record<FeedbackStatus, string> = {
  [FeedbackStatus.NeedsDiagnosis]:
    'diagnosed_at IS NULL AND verified_at IS NULL',
  [FeedbackStatus.NeedsVerification]:
    'diagnosed_at IS NOT NULL AND verified_at IS NULL',
  [FeedbackStatus.Verified]: 'verified_at IS NOT NULL',
  [FeedbackStatus.Regression]: 'regression_added_at IS NOT NULL',
};

type NewCase = Pick<
  FeedbackCase,
  | 'requestId'
  | 'sourceId'
  | 'category'
  | 'question'
  | 'topK'
  | 'note'
  | 'sources'
> & { reporterId: string; addToRegression?: boolean };

@Injectable()
export class AnswerFeedbackStore {
  constructor(private readonly db: DataSource) {}

  async create(input: NewCase): Promise<{ id: string } | undefined> {
    // Adding a note changes what was reviewed, so reset the workflow atomically.
    const update = input.addToRegression
      ? `SET regression_added_at = EXCLUDED.regression_added_at
         WHERE existing.reporter_id = EXCLUDED.reporter_id
           AND existing.regression_added_at IS NULL`
      : `SET note = EXCLUDED.note, category = EXCLUDED.category,
             cause = NULL, repair = NULL, diagnosed_at = NULL,
             recheck_request_id = NULL, recheck_sources = NULL,
             verification_note = NULL, verified_at = NULL,
             revision = existing.revision + 1
         WHERE existing.reporter_id = EXCLUDED.reporter_id
           AND existing.note = '' AND EXCLUDED.note <> ''`;
    const rows: { id: string }[] = await this.db.query(
      `
      INSERT INTO kh_answer_feedback AS existing
        (request_id, reporter_id, source_id, category, question, top_k, note, sources, regression_added_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, CASE WHEN $9 THEN statement_timestamp() END)
      ON CONFLICT (request_id, source_id) DO UPDATE ${update}
      RETURNING id`,
      [
        input.requestId,
        input.reporterId,
        input.sourceId,
        input.category,
        input.question,
        input.topK,
        input.note,
        JSON.stringify(input.sources),
        input.addToRegression ?? false,
      ],
    );
    if (rows.length) return rows[0];
    // Retries reuse the original row, including one written concurrently.
    const [existing]: { id: string }[] = await this.db.query(
      `
      SELECT id FROM kh_answer_feedback WHERE request_id = $1 AND source_id = $2 AND reporter_id = $3`,
      [input.requestId, input.sourceId, input.reporterId],
    );
    return existing;
  }

  async page(offset: number, status?: FeedbackStatus) {
    const where = status ? `WHERE ${statusConditions[status]}` : '';
    const sort =
      status === FeedbackStatus.Regression
        ? 'regression_added_at'
        : 'created_at';
    const items: FeedbackCase[] = await this.db.query(
      `SELECT ${columns} FROM kh_answer_feedback ${where}
      ORDER BY ${sort} DESC, id DESC LIMIT $1 OFFSET $2`,
      [pageSize + 1, offset],
    );
    return {
      items: items.slice(0, pageSize),
      hasMore: items.length > pageSize,
    };
  }

  async find(id: string): Promise<FeedbackCase | undefined> {
    const [row]: FeedbackCase[] = await this.db.query(
      `SELECT ${columns} FROM kh_answer_feedback WHERE id = $1`,
      [id],
    );
    return row;
  }

  async diagnose(
    id: string,
    revision: number,
    cause: FeedbackCause,
    repair: string,
    diagnosedAt: Date,
  ): Promise<FeedbackCase | undefined> {
    const [[row]]: [FeedbackCase[], number] = await this.db.query(
      `UPDATE kh_answer_feedback
      SET cause = $3, repair = $4, diagnosed_at = $5, revision = revision + 1
      WHERE id = $1 AND revision = $2 AND verified_at IS NULL RETURNING ${columns}`,
      [id, revision, cause, repair, diagnosedAt],
    );
    return row;
  }

  async verify(
    id: string,
    revision: number,
    recheck: {
      requestId: string;
      sources: FeedbackCase['sources'];
      note: string;
    },
  ): Promise<FeedbackCase | undefined> {
    const [[row]]: [FeedbackCase[], number] = await this.db.query(
      `UPDATE kh_answer_feedback
      SET recheck_request_id = $3, recheck_sources = $4::jsonb, verification_note = $5,
          verified_at = statement_timestamp(), revision = revision + 1
      WHERE id = $1 AND revision = $2 AND diagnosed_at IS NOT NULL AND verified_at IS NULL RETURNING ${columns}`,
      [
        id,
        revision,
        recheck.requestId,
        JSON.stringify(recheck.sources),
        recheck.note,
      ],
    );
    return row;
  }
}
