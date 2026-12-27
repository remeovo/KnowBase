import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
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
};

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
    const citation = [
      {
        documentId: target.documentId,
        reference: { version: target.version, contentId: target.contentId },
      },
    ];
    // The published revision owns its source references, so a page appears once.
    return this.db.query<ImpactPage[]>(
      `SELECT page.id, snapshot.revision, snapshot.title, snapshot.sections,
              snapshot.input_sources AS "inputSources"
       FROM kh_wiki_page page
       JOIN kh_wiki_revision snapshot ON snapshot.page_id = page.id
         AND snapshot.revision = page.published_revision
       WHERE page.workspace_id = $1 AND ($3::uuid IS NULL OR page.id > $3)
         AND (snapshot.input_sources @> $2::jsonb
           OR snapshot.sections @> jsonb_build_array(jsonb_build_object('citations', $2::jsonb)))
       ORDER BY page.id LIMIT 24`,
      [target.workspaceId, JSON.stringify(citation), after],
    );
  }
}
