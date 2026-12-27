import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { RagQueryService } from '../rag/rag-query.service';
import { UserService } from '../users/user.service';
import { WorkspaceAccessStore } from '../workspaces/workspace-access.store';
import { withWorkspace } from '../workspaces/workspace-context';
import { wikiCitationKey } from './wiki-citation-key';
import type { WikiCitationDto } from './wiki-draft.dto';
import { WikiPageStore } from './wiki-page.store';
import { WikiRebuildService } from './wiki-rebuild.service';
import type { WikiReleaseDraftMessage } from './wiki-release-selection';

@Injectable()
export class WikiReleaseDraftService {
  constructor(
    private readonly db: DataSource,
    private readonly users: UserService,
    private readonly workspaces: WorkspaceAccessStore,
    private readonly pages: WikiPageStore,
    private readonly rag: RagQueryService,
    private readonly rebuilds: WikiRebuildService,
  ) {}

  async run(task: WikiReleaseDraftMessage) {
    const {
      workspaceId,
      reviewerId,
      documentId,
      version,
      contentId,
      selection,
    } = task;
    const account = await this.users.findById(reviewerId);
    if (!account || !(await this.isCurrent(task))) return;
    const workspace = await this.workspaces.find(reviewerId, workspaceId);
    if (workspace?.role !== 'ADMIN') return;
    const user = withWorkspace(this.users.toAuthUser(account), workspace);
    const page = await this.pages.find(
      selection.pageId,
      'published',
      workspaceId,
    );
    if (
      !page ||
      page.revision !== selection.revision ||
      page.stateVersion !== selection.stateVersion ||
      page.draftRevision !== null
    )
      return;

    const replaced = (citation: WikiCitationDto) =>
      citation.documentId === documentId &&
      citation.reference.version === version - 1 &&
      citation.reference.contentId === task.previousContentId;
    const citations = [
      ...page.inputSources,
      ...page.sections.flatMap((section) => section.citations),
    ];
    if (!citations.some(replaced)) return;
    const retained = new Map(
      citations
        .filter((citation) => !replaced(citation))
        .map((citation) => [wikiCitationKey(citation), citation]),
    );
    // Reuse the manual rebuild's input cap while preserving every other source.
    const slots = 4 - retained.size;
    if (slots <= 0) return;
    try {
      const query = [
        page.title,
        ...page.sections
          .filter((section) => section.citations.some(replaced))
          .map((section) => section.heading),
      ]
        .join(' ')
        .slice(0, 1000);
      const hits = await this.rag.searchDocument(
        documentId,
        { query, topK: slots },
        user,
        AbortSignal.timeout(15000),
      );
      const replacements = hits.flatMap(({ sourceReference, content }) =>
        sourceReference?.version === version &&
        sourceReference.contentId === contentId &&
        content.trim()
          ? [{ documentId, reference: sourceReference }]
          : [],
      );
      if (!replacements.length) return;
      await this.rebuilds.rebuild(
        selection.pageId,
        {
          title: page.title,
          sources: [
            ...new Map([
              ...retained,
              ...replacements.map(
                (citation) => [wikiCitationKey(citation), citation] as const,
              ),
            ]).values(),
          ],
          stateVersion: selection.stateVersion,
          replaceDraft: false,
        },
        user,
        undefined,
        {
          relatedPageIds: page.relatedPageIds,
          requiredSource: { documentId, contentId },
          canAppend: (manager) => this.canAppend(task, manager),
        },
      );
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ConflictException
      )
        return;
      throw error;
    }
  }

  private async canAppend(
    task: WikiReleaseDraftMessage,
    manager: EntityManager,
  ) {
    if (!(await this.isCurrent(task, manager, true))) return false;
    const account = await this.users.findById(task.reviewerId);
    const workspace = await this.workspaces.find(
      task.reviewerId,
      task.workspaceId,
      manager,
      true,
    );
    return Boolean(account && workspace?.role === 'ADMIN');
  }

  private async isCurrent(
    task: WikiReleaseDraftMessage,
    manager: EntityManager = this.db.manager,
    lock = false,
  ) {
    const rows = await manager.query(
      `SELECT 1 FROM kh_document WHERE id=$1 AND workspace_id=$2 AND status='PUBLISHED'
       AND version=$3 AND content_id=$4 ${lock ? 'FOR SHARE' : ''}`,
      [task.documentId, task.workspaceId, task.version, task.contentId],
    );
    return rows.length === 1;
  }
}
