import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { DocumentAccessService } from '../authorization/document-access.service';
import { workspaceId } from '../workspaces/workspace-context';
import { WikiReleaseImpactStore } from './wiki-release-impact.store';
import { maxWikiReleaseSelections } from './wiki-release-selection';
import { WikiSourcesService } from './wiki-sources.service';

const previewSize = 8;

@Injectable()
export class WikiReleaseImpactService {
  constructor(
    private readonly access: DocumentAccessService,
    private readonly store: WikiReleaseImpactStore,
    private readonly sources: WikiSourcesService,
  ) {}

  async preview(
    documentId: string,
    draftContentId: string,
    user: AuthUser,
    after: string | null,
  ) {
    this.access.assertCanReview(user);
    const scope = workspaceId(user);
    const current = await this.requireTarget(documentId, scope, draftContentId);
    const target = { documentId, workspaceId: scope, ...current };
    const visible = this.sources.visibilityCheck(user);
    const pages: {
      id: string;
      title: string;
      revision: number;
      stateVersion: number;
      hasDraft: boolean;
    }[] = [];
    while (pages.length <= previewSize) {
      const candidates = await this.store.candidates(target, after);
      if (!candidates.length) break;
      for (const {
        id,
        title,
        revision,
        stateVersion,
        hasDraft,
        sections,
        inputSources,
      } of candidates) {
        if (await visible({ title, sections }, inputSources)) {
          pages.push({ id, title, revision, stateVersion, hasDraft });
          if (pages.length > previewSize) break;
        }
      }
      after = candidates[candidates.length - 1].id;
    }
    const latest = await this.requireTarget(documentId, scope, draftContentId);
    if (
      latest.version !== current.version ||
      latest.contentId !== current.contentId
    )
      throw this.changed();
    return {
      baseVersion: current.version,
      version: current.version + 1,
      pages: pages.slice(0, previewSize),
      next: pages.length > previewSize ? pages[previewSize - 1].id : null,
      maxSelections: maxWikiReleaseSelections,
    };
  }

  private async requireTarget(
    documentId: string,
    scope: string,
    draftContentId: string,
  ) {
    const row = await this.store.target(documentId, scope, draftContentId);
    if (!row) throw new NotFoundException('document not found');
    if (row.status !== 'PUBLISHED' || !row.pending) throw this.changed();
    return row;
  }

  private changed() {
    return new ConflictException(
      'document release changed; reload and try again',
    );
  }
}
