import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { WikiReleaseSelection } from './wiki-release-selection';
import type { WikiRevision } from './wiki-page.store';

export interface DocumentReleaseTarget {
  documentId: string;
  workspaceId: string;
  version: number;
  contentId: string;
}

type ImpactPage = Pick<
  WikiRevision,
  'revision' | 'title' | 'sections' | 'inputSources'
> & {
  id: string;
  stateVersion: number;
  hasDraft: boolean;
};

const publication = `FROM kh_wiki_page page
  JOIN kh_wiki_revision snapshot ON snapshot.page_id = page.id
    AND snapshot.revision = page.published_revision`;
const dependsOnTarget = `(snapshot.input_sources @> $2::jsonb
  OR snapshot.sections @> jsonb_build_array(jsonb_build_object('citations', $2::jsonb)))`;

function sourceReference(target: DocumentReleaseTarget) {
  return JSON.stringify([
    {
      documentId: target.documentId,
      reference: { version: target.version, contentId: target.contentId },
    },
  ]);
}

@Injectable()
export class WikiReleaseImpactStore {
  constructor(private readonly db: DataSource) {}

  async target(
    documentId: string,
    workspaceId: string,
    draftContentId: string,
  ) {
    const [row] = await this.db.query<
      { status: string; version: number; contentId: string; pending: boolean }[]
    >(
      `SELECT doc.status, doc.version, doc.content_id AS "contentId",
              release.document_id IS NOT NULL AS pending
       FROM kh_document doc
       LEFT JOIN kh_document_release release ON release.document_id = doc.id
         AND release.base_version = doc.version AND release.content_id = $3
         AND release.state = 'PENDING_REVIEW'
       WHERE doc.id = $1 AND doc.workspace_id = $2`,
      [documentId, workspaceId, draftContentId],
    );
    return row;
  }

  candidates(target: DocumentReleaseTarget, after: string | null) {
    return this.db.query<ImpactPage[]>(
      `SELECT page.id, snapshot.revision, snapshot.title, snapshot.sections,
              snapshot.input_sources AS "inputSources", page.state_version AS "stateVersion",
              page.draft_revision IS NOT NULL AS "hasDraft"
       ${publication}
       WHERE page.workspace_id = $1 AND ($3::uuid IS NULL OR page.id > $3)
         AND ${dependsOnTarget}
       ORDER BY page.id LIMIT 24`,
      [target.workspaceId, sourceReference(target), after],
    );
  }

  async selectedAreCurrent(
    manager: EntityManager,
    target: DocumentReleaseTarget,
    selections: readonly WikiReleaseSelection[],
  ) {
    const rows: { id: string }[] = await manager.query(
      `SELECT page.id ${publication}
       JOIN jsonb_to_recordset($3::jsonb) AS selected("pageId" uuid, revision int, "stateVersion" int)
         ON page.id = selected."pageId" AND page.published_revision = selected.revision
         AND page.state_version = selected."stateVersion"
       WHERE page.workspace_id = $1 AND page.draft_revision IS NULL AND ${dependsOnTarget}
       ORDER BY page.id FOR SHARE OF page`,
      [target.workspaceId, sourceReference(target), JSON.stringify(selections)],
    );
    return rows.length === selections.length;
  }
}
