import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager, QueryFailedError } from 'typeorm';
import { LEGACY_WORKSPACE_ID } from '../workspaces/workspace-context';
import type { SaveWikiBookDto, UpdateWikiBookDto } from './wiki-book.dto';

export interface WikiBookOutline {
  id: string;
  title: string;
  description: string;
  structureVersion: number;
  pageIds: string[];
}

export class WikiBookMembershipConflict extends Error {}

const outline = `book.id, book.title, book.description, book.structure_version AS "structureVersion",
  ARRAY(SELECT entry.page_id FROM kh_wiki_book_entry entry
    WHERE entry.book_id = book.id ORDER BY entry.position) AS "pageIds"`;
const pageSize = 6;

@Injectable()
export class WikiBookStore {
  constructor(private readonly db: DataSource) {}

  async list(before?: string, workspace = LEGACY_WORKSPACE_ID) {
    const rows: Array<WikiBookOutline & { cursor: string }> =
      await this.db.query(
        `SELECT ${outline}, book.browse_key AS cursor FROM kh_wiki_book book
       WHERE ($1::uuid IS NULL OR book.browse_key < $1) AND book.workspace_id = $3
       ORDER BY book.browse_key DESC LIMIT $2`,
        [before ?? null, pageSize + 1, workspace],
      );
    return {
      rows: rows.slice(0, pageSize),
      next: rows.length > pageSize ? rows[pageSize - 1].cursor : null,
    };
  }

  async find(
    id: string,
    workspace = LEGACY_WORKSPACE_ID,
  ): Promise<WikiBookOutline | undefined> {
    const [row]: WikiBookOutline[] = await this.db.query(
      `SELECT ${outline} FROM kh_wiki_book book WHERE book.id = $1 AND book.workspace_id = $2`,
      [id, workspace],
    );
    return row;
  }

  async containing(
    pageId: string,
    workspace = LEGACY_WORKSPACE_ID,
  ): Promise<WikiBookOutline | undefined> {
    const [row]: WikiBookOutline[] = await this.db.query(
      `SELECT ${outline} FROM kh_wiki_book book
       JOIN kh_wiki_book_entry membership ON membership.book_id = book.id
       WHERE membership.page_id = $1 AND book.workspace_id = $2`,
      [pageId, workspace],
    );
    return row;
  }

  async currentPublications(
    id: string,
    expected: Array<{ id: string; revision: number }>,
    workspace = LEGACY_WORKSPACE_ID,
  ) {
    if (!expected.length) return new Set<string>();
    const rows: Array<{ id: string }> = await this.db.query(
      `SELECT page.id FROM kh_wiki_book_entry entry
       JOIN kh_wiki_page page ON page.id = entry.page_id
       JOIN unnest($2::uuid[], $3::int[]) AS expected(id, revision)
         ON expected.id = page.id AND expected.revision = page.published_revision
       WHERE entry.book_id = $1 AND entry.workspace_id = $4`,
      [
        id,
        expected.map((page) => page.id),
        expected.map((page) => page.revision),
        workspace,
      ],
    );
    return new Set(rows.map((row) => row.id));
  }

  create(input: SaveWikiBookDto, workspace = LEGACY_WORKSPACE_ID) {
    return this.write(async (tx) => {
      const [book]: { id: string }[] = await tx.query(
        `INSERT INTO kh_wiki_book (title, description, workspace_id) VALUES ($1, $2, $3) RETURNING id`,
        [input.title, input.description, workspace],
      );
      await this.replaceEntries(tx, book.id, input.pageIds, workspace);
      return { id: book.id, structureVersion: 1 };
    });
  }

  update(
    id: string,
    input: UpdateWikiBookDto,
    workspace = LEGACY_WORKSPACE_ID,
  ) {
    return this.write(async (tx) => {
      const [rows]: [{ structureVersion: number }[], number] = await tx.query(
        `UPDATE kh_wiki_book SET title = $2, description = $3, structure_version = structure_version + 1
         WHERE id = $1 AND structure_version = $4 AND workspace_id = $5 RETURNING structure_version AS "structureVersion"`,
        [id, input.title, input.description, input.structureVersion, workspace],
      );
      if (!rows[0]) return undefined;
      await this.replaceEntries(tx, id, input.pageIds, workspace);
      return { id, ...rows[0] };
    });
  }

  private async replaceEntries(
    tx: EntityManager,
    id: string,
    pageIds: string[],
    workspace: string,
  ) {
    await tx.query('DELETE FROM kh_wiki_book_entry WHERE book_id = $1', [id]);
    if (!pageIds.length) return;
    await tx.query(
      `INSERT INTO kh_wiki_book_entry (book_id, page_id, position, workspace_id)
       SELECT $1, picked.page_id, picked.position::int, $3
       FROM unnest($2::uuid[]) WITH ORDINALITY AS picked(page_id, position) ORDER BY picked.page_id`,
      [id, pageIds, workspace],
    );
  }

  private async write<Result>(task: (tx: EntityManager) => Promise<Result>) {
    try {
      return await this.db.transaction(task);
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        ['23503', '23505', '40P01'].includes(error.driverError.code)
      )
        throw new WikiBookMembershipConflict();
      throw error;
    }
  }
}
