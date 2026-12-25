import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { SourceQueryService } from '../rag/source-query.service';
import type { WikiCitationDto, WikiDraftDto } from './wiki-draft.dto';

export function wikiCitationKey({ documentId, reference }: WikiCitationDto) {
  const { version, contentId, generation, chunkIndex } = reference;
  return JSON.stringify([
    documentId,
    version,
    contentId,
    generation,
    chunkIndex,
  ]);
}

@Injectable()
export class WikiSourcesService {
  constructor(private readonly sources: SourceQueryService) {}

  visibilityCheck(user: AuthUser) {
    const verified = new Map<string, Promise<boolean>>();
    return async (
      draft: WikiDraftDto,
      inputSources: readonly WikiCitationDto[],
    ) => {
      for (const citation of [
        ...inputSources,
        ...draft.sections.flatMap(({ citations }) => citations),
      ]) {
        const key = wikiCitationKey(citation);
        let allowed = verified.get(key);
        if (!allowed) {
          allowed = this.read(citation, user).then(
            () => true,
            (error: unknown) => {
              if (error instanceof NotFoundException) return false;
              throw error;
            },
          );
          verified.set(key, allowed);
        }
        if (!(await allowed)) return false;
      }
      return true;
    };
  }

  async visible(
    draft: WikiDraftDto,
    user: AuthUser,
    inputSources: readonly WikiCitationDto[],
  ) {
    try {
      await this.assertCurrent(draft, user, inputSources);
      return true;
    } catch (error) {
      if (error instanceof NotFoundException) return false;
      throw error;
    }
  }

  async assertCurrent(
    draft: WikiDraftDto,
    user: AuthUser,
    inputSources: readonly WikiCitationDto[] = [],
  ): Promise<void> {
    const seen = new Set<string>();
    for (const citation of [
      ...inputSources,
      ...draft.sections.flatMap(({ citations }) => citations),
    ]) {
      const key = wikiCitationKey(citation);
      if (seen.has(key)) continue;
      await this.read(citation, user);
      seen.add(key);
    }
  }

  async read({ documentId, reference }: WikiCitationDto, user: AuthUser) {
    try {
      return await this.sources.resolve(documentId, reference, user);
    } catch (error) {
      if (
        error instanceof HttpException &&
        [403, 404, 409].includes(error.getStatus())
      )
        throw new NotFoundException('Wiki sources are unavailable');
      throw error;
    }
  }
}
