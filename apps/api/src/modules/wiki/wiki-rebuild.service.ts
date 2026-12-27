import type { EntityManager } from 'typeorm';
import {
  BadGatewayException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  checkAnswerDeadline,
  runWithAnswerDeadline,
} from '../answer/answer-execution';
import type { AuthUser } from '../auth/auth.types';
import { observeAsyncStage } from '../observability/answer-telemetry';
import { workspaceId } from '../workspaces/workspace-context';
import { WikiDraftComposer } from './wiki-draft-composer';
import type { RebuildWikiDraftDto } from './wiki-draft.dto';
import { canEditWiki } from './wiki-page.service';
import { WikiPageStore } from './wiki-page.store';
import { newWikiSectionIds } from './wiki-section-order';
import { WikiSourcesService } from './wiki-sources.service';

const changed = () =>
  new ConflictException('Wiki changed; reload before continuing');

@Injectable()
export class WikiRebuildService {
  constructor(
    private readonly pages: WikiPageStore,
    private readonly composer: WikiDraftComposer,
    private readonly sources: WikiSourcesService,
  ) {}

  async prepare(id: string, user: AuthUser) {
    const head = await this.editorHead(id, user);
    return {
      stateVersion: head.stateVersion,
      hasDraft: head.draftRevision !== null,
    };
  }

  rebuild(
    id: string,
    input: RebuildWikiDraftDto,
    user: AuthUser,
    signal?: AbortSignal,
    release?: {
      relatedPageIds?: string[];
      requiredSource: { documentId: string; contentId: string };
      canAppend: (tx: EntityManager) => Promise<boolean>;
    },
  ) {
    return runWithAnswerDeadline(async (execution) => {
      const head = await observeAsyncStage('wiki.editable_page', async () => {
        const current = await this.editorHead(id, user);
        if (current.stateVersion !== input.stateVersion) throw changed();
        if (current.draftRevision !== null && !input.replaceDraft)
          throw new ConflictException(
            'Confirm replacing the current Wiki draft',
          );
        return current;
      });
      checkAnswerDeadline();
      const draft = await this.composer.compose(input, user, execution);
      const requiredSource = release?.requiredSource;
      if (
        requiredSource &&
        !draft.sections.some(({ citations }) =>
          citations.some(
            ({ documentId, reference }) =>
              documentId === requiredSource.documentId &&
              reference.contentId === requiredSource.contentId,
          ),
        )
      )
        throw new BadGatewayException('Wiki draft must cite the new source');
      await observeAsyncStage('wiki.recheck_sources', () =>
        this.sources.assertCurrent(draft, user, input.sources),
      );
      checkAnswerDeadline();
      const sections = newWikiSectionIds(draft.sections, head.latestRevision);
      await observeAsyncStage('wiki.save_draft', async () => {
        if (
          !(await this.pages.append(
            head,
            user.id,
            { ...draft, sections, relatedPageIds: release?.relatedPageIds },
            input.sources,
            undefined,
            release?.canAppend,
          ))
        )
          throw changed();
      });
      return { id, status: 'draft' as const };
    }, signal);
  }

  private async editorHead(id: string, user: AuthUser) {
    const head = await this.pages.findHead(id, workspaceId(user));
    if (!head || !canEditWiki(head, user)) throw new NotFoundException();
    return head;
  }
}
