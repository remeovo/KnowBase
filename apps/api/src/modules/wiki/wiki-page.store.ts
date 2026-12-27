import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { LEGACY_WORKSPACE_ID } from '../workspaces/workspace-context';
import type {
  WikiCitationDto,
  WikiDraftDto,
  WikiStoredSection,
} from './wiki-draft.dto';

export interface WikiHead {
  id: string;
  authorId: string;
  stateVersion: number;
  latestRevision: number;
  draftRevision: number | null;
  publishedRevision: number | null;
}

export interface WikiRevision extends WikiDraftDto {
  sections: WikiStoredSection[];
  relatedPageIds?: string[];
  revision: number;
  publishedAt: Date | null;
  restoredFrom: number | null;
  inputSources: WikiCitationDto[];
}

export type WikiPage = WikiHead & WikiRevision;
export type WikiView = 'default' | 'draft' | 'published' | 'editable';

const headFields = `page.id, page.author_id AS "authorId",
  page.state_version AS "stateVersion", page.latest_revision AS "latestRevision",
  page.draft_revision AS "draftRevision", page.published_revision AS "publishedRevision"`;
const revisionFields = `snapshot.revision, snapshot.title, snapshot.sections,
  snapshot.published_at AS "publishedAt", snapshot.restored_from AS "restoredFrom",
  snapshot.input_sources AS "inputSources", snapshot.related_page_ids AS "relatedPageIds"`;
const pointer = {
  default: 'COALESCE(page.published_revision, page.draft_revision)',
  draft: 'page.draft_revision',
  published: 'page.published_revision',
  editable: 'COALESCE(page.draft_revision, page.published_revision)',
};
const pageSize = 8;

function paginate<Row, Cursor>(rows: Row[], cursor: (row: Row) => Cursor) {
  return {
    rows: rows.slice(0, pageSize),
    next: rows.length > pageSize ? cursor(rows[pageSize - 1]) : null,
  };
}

@Injectable()
export class WikiPageStore {
  constructor(private readonly db: DataSource) {}

  async insert(
    authorId: string,
    draft: WikiDraftDto,
    inputSources: readonly WikiCitationDto[] = [],
    workspace = LEGACY_WORKSPACE_ID,
  ): Promise<{ id: string }> {
    return this.db.transaction(async (tx) => {
      const [page]: { id: string }[] = await tx.query(
        `INSERT INTO kh_wiki_page (author_id, workspace_id) VALUES ($1, $2) RETURNING id`,
        [authorId, workspace],
      );
      await this.insertDraft(tx, page.id, 1, authorId, draft, inputSources);
      return page;
    });
  }

  async findHead(
    id: string,
    workspace = LEGACY_WORKSPACE_ID,
  ): Promise<WikiHead | undefined> {
    const [row]: WikiHead[] = await this.db.query(
      `SELECT ${headFields} FROM kh_wiki_page page WHERE page.id = $1 AND page.workspace_id = $2`,
      [id, workspace],
    );
    return row;
  }

  async find(
    id: string,
    view: WikiView = 'default',
    workspace = LEGACY_WORKSPACE_ID,
  ): Promise<WikiPage | undefined> {
    const [row]: WikiPage[] = await this.db.query(
      `SELECT ${headFields}, ${revisionFields} FROM kh_wiki_page page
       JOIN kh_wiki_revision snapshot ON snapshot.page_id = page.id
         AND snapshot.revision = ${pointer[view]}
       WHERE page.id = $1 AND page.workspace_id = $2`,
      [id, workspace],
    );
    return row;
  }

  async list(
    published: boolean,
    author: string | null,
    before?: string,
    unfiled = false,
    workspace = LEGACY_WORKSPACE_ID,
  ) {
    const column = published ? pointer.published : pointer.draft;
    const scope = unfiled
      ? 'AND NOT EXISTS (SELECT 1 FROM kh_wiki_book_entry entry WHERE entry.page_id = page.id)'
      : '';
    const rows: WikiPage[] = await this.db.query(
      `SELECT ${headFields}, ${revisionFields} FROM kh_wiki_page page
       JOIN kh_wiki_revision snapshot ON snapshot.page_id = page.id
         AND snapshot.revision = ${column}
       WHERE ${column} IS NOT NULL AND ($1::uuid IS NULL OR page.author_id = $1)
         AND ($2::uuid IS NULL OR page.id < $2) AND page.workspace_id = $4
         ${scope}
       ORDER BY page.id DESC LIMIT $3`,
      [author, before ?? null, pageSize + 1, workspace],
    );
    return paginate(rows, (row) => row.id);
  }

  async publications(
    ids: readonly string[],
    workspace = LEGACY_WORKSPACE_ID,
  ): Promise<WikiPage[]> {
    if (!ids.length) return [];
    return this.db.query(
      `SELECT ${headFields}, ${revisionFields} FROM kh_wiki_page page
       JOIN kh_wiki_revision snapshot ON snapshot.page_id = page.id
         AND snapshot.revision = page.published_revision
       WHERE page.id = ANY($1::uuid[]) AND page.workspace_id = $2 ORDER BY array_position($1::uuid[], page.id)`,
      [ids, workspace],
    );
  }

  async findRevision(
    id: string,
    revision: number,
    workspace = LEGACY_WORKSPACE_ID,
  ): Promise<WikiRevision | undefined> {
    const [row]: WikiRevision[] = await this.db.query(
      `SELECT ${revisionFields} FROM kh_wiki_revision snapshot JOIN kh_wiki_page page ON page.id = snapshot.page_id
       WHERE snapshot.page_id = $1 AND snapshot.revision = $2 AND page.workspace_id = $3`,
      [id, revision, workspace],
    );
    return row;
  }

  async listRevisions(head: WikiHead, before?: number) {
    const rows: WikiRevision[] = await this.db.query(
      `SELECT ${revisionFields} FROM kh_wiki_revision snapshot
       WHERE snapshot.page_id = $1 AND snapshot.revision <= $2
         AND ($3::int IS NULL OR snapshot.revision < $3)
       ORDER BY snapshot.revision DESC LIMIT $4`,
      [head.id, head.latestRevision, before ?? null, pageSize + 1],
    );
    return paginate(rows, (row) => row.revision);
  }

  async append(
    head: WikiHead,
    editorId: string,
    draft: WikiDraftDto & { relatedPageIds?: string[] },
    inputSources: readonly WikiCitationDto[],
    restoredFrom?: number,
    canAppend?: (tx: EntityManager) => Promise<boolean>,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (canAppend && !(await canAppend(tx))) return false;
      const [, affected]: [unknown[], number] = await tx.query(
        `UPDATE kh_wiki_page SET latest_revision = latest_revision + 1,
           state_version = state_version + 1 WHERE id = $1 AND state_version = $2`,
        [head.id, head.stateVersion],
      );
      if (affected !== 1) return false;
      await this.insertDraft(
        tx,
        head.id,
        head.latestRevision + 1,
        editorId,
        draft,
        inputSources,
        restoredFrom,
      );
      return true;
    });
  }

  async publish(head: WikiHead, reviewerId: string): Promise<boolean> {
    const [row]: { id: string }[] = await this.db.query(
      `WITH promoted AS (
         UPDATE kh_wiki_page SET published_revision = draft_revision, draft_revision = NULL,
           state_version = state_version + 1
         WHERE id = $1 AND state_version = $2 AND draft_revision IS NOT NULL
         RETURNING id, published_revision
       ), reviewed AS (
         UPDATE kh_wiki_revision snapshot SET reviewer_id = $3, published_at = statement_timestamp()
         FROM promoted WHERE snapshot.page_id = promoted.id AND snapshot.revision = promoted.published_revision
         RETURNING promoted.id
       ) SELECT id FROM reviewed`,
      [head.id, head.stateVersion, reviewerId],
    );
    return Boolean(row);
  }

  async withdraw(head: WikiHead): Promise<boolean> {
    const [, affected]: [unknown[], number] = await this.db.query(
      `UPDATE kh_wiki_page SET published_revision = NULL, state_version = state_version + 1
       WHERE id = $1 AND state_version = $2 AND published_revision IS NOT NULL`,
      [head.id, head.stateVersion],
    );
    return affected === 1;
  }

  private async insertDraft(
    tx: EntityManager,
    id: string,
    revision: number,
    editorId: string,
    draft: WikiDraftDto & { relatedPageIds?: string[] },
    inputSources: readonly WikiCitationDto[],
    restoredFrom?: number,
  ) {
    await tx.query(
      `INSERT INTO kh_wiki_revision (page_id, revision, editor_id, title, sections, input_sources, restored_from, related_page_ids)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8::uuid[])`,
      [
        id,
        revision,
        editorId,
        draft.title,
        JSON.stringify(draft.sections),
        JSON.stringify(inputSources),
        restoredFrom ?? null,
        draft.relatedPageIds ?? [],
      ],
    );
    await tx.query(
      'UPDATE kh_wiki_page SET draft_revision = $2 WHERE id = $1',
      [id, revision],
    );
  }
}
