import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

interface StoredDraft {
  content: string;
  revision: number;
  updatedAt: Date;
}

@Injectable()
export class EvaluationDraftStore {
  constructor(private readonly db: DataSource) {}

  async find(
    workspace: string,
    fileName: string,
  ): Promise<StoredDraft | undefined> {
    const [draft] = await this.db.query<StoredDraft[]>(
      `SELECT content, revision, updated_at AS "updatedAt"
       FROM kh_evaluation_draft WHERE workspace_id = $1 AND file_name = $2`,
      [workspace, fileName],
    );
    return draft;
  }

  async save(
    workspace: string,
    fileName: string,
    content: string,
    revision: number,
  ): Promise<StoredDraft | undefined> {
    const write =
      revision === 0
        ? `INSERT INTO kh_evaluation_draft (workspace_id, file_name, content, revision)
         VALUES ($1, $2, $3, 1) ON CONFLICT (workspace_id, file_name) DO NOTHING`
        : `UPDATE kh_evaluation_draft
         SET content = $3, revision = revision + 1, updated_at = NOW()
         WHERE workspace_id = $1 AND file_name = $2 AND revision = $4`;
    const [draft] = await this.db.query<StoredDraft[]>(
      `WITH saved AS (${write} RETURNING content, revision, updated_at)
       SELECT content, revision, updated_at AS "updatedAt" FROM saved`,
      revision === 0
        ? [workspace, fileName, content]
        : [workspace, fileName, content, revision],
    );
    return draft;
  }
}
