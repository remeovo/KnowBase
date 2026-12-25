import { Injectable } from '@nestjs/common';
import { runWithAnswerDeadline } from '../answer/answer-execution';
import type { AuthUser } from '../auth/auth.types';
import { WikiDraftComposer } from './wiki-draft-composer';
import type { GenerateWikiDraftDto } from './wiki-draft.dto';
import { WikiPageService } from './wiki-page.service';

@Injectable()
export class WikiGenerationService {
  constructor(
    private readonly composer: WikiDraftComposer,
    private readonly pages: WikiPageService,
  ) {}

  generate(input: GenerateWikiDraftDto, user: AuthUser, signal: AbortSignal) {
    return runWithAnswerDeadline(async (execution) => {
      const draft = await this.composer.compose(input, user, execution);
      return this.pages.create(draft, user, input.sources, execution.signal);
    }, signal);
  }
}
