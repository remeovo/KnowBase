import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  FeedbackStatus,
  type FeedbackCase,
  type FeedbackCause,
} from './answer-feedback.types';

const columns = `id, request_id AS "requestId", source_id AS "sourceId", category,
  question, top_k AS "topK", note, sources, created_at AS "createdAt", revision,
  cause, repair, diagnosed_at AS "diagnosedAt", recheck_request_id AS "recheckRequestId",
  recheck_sources AS "recheckSources", verification_note AS "verificationNote", verified_at AS "verifiedAt"`;
const pageSize = 30;
const statusConditions: Record<FeedbackStatus, string> = {
  [FeedbackStatus.NeedsDiagnosis]:
    'diagnosed_at IS NULL AND verified_at IS NULL',
  [FeedbackStatus.NeedsVerification]:
    'diagnosed_at IS NOT NULL AND verified_at IS NULL',
  [FeedbackStatus.Verified]: 'verified_at IS NOT NULL',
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
> & { reporterId: string };

@Injectable()
export class AnswerFeedbackStore {
  constructor(private readonly db: DataSource) {}

  async create(input: NewCase): Promise<{ id: string }> {
    const rows: { id: string }[] = await this.db.query(
      `
      INSERT INTO kh_answer_feedback
        (request_id, reporter_id, source_id, category, question, top_k, note, sources)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
      ON CONFLICT (request_id, source_id) DO NOTHING RETURNING id`,
      [
        input.requestId,
        input.reporterId,
        input.sourceId,
        input.category,
        input.question,
        input.topK,
        input.note,
        JSON.stringify(input.sources),
      ],
    );
    if (rows.length) return rows[0];
    // A separate statement sees the winning insert even after a concurrent retry.
    const [existing]: { id: string }[] = await this.db.query(
      `
      SELECT id FROM kh_answer_feedback WHERE request_id = $1 AND source_id = $2 AND reporter_id = $3`,
      [input.requestId, input.sourceId, input.reporterId],
    );
    return existing;
  }

  async page(offset: number, status?: FeedbackStatus) {
    const where = status ? `WHERE ${statusConditions[status]}` : '';
    const items: FeedbackCase[] = await this.db.query(
      `SELECT ${columns} FROM kh_answer_feedback ${where}
      ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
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
  ): Promise<FeedbackCase | undefined> {
    const [[row]]: [FeedbackCase[], number] = await this.db.query(
      `UPDATE kh_answer_feedback
      SET cause = $3, repair = $4, diagnosed_at = statement_timestamp(), revision = revision + 1
      WHERE id = $1 AND revision = $2 AND verified_at IS NULL RETURNING ${columns}`,
      [id, revision, cause, repair],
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
