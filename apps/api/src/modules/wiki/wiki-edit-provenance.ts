import { BadRequestException } from '@nestjs/common';
import type { WikiCitationDto, WikiStoredSection } from './wiki-draft.dto';
import { wikiCitationKey } from './wiki-citation-key';

const maxRetainedWikiSources = 32;

export function retainWikiEditSources(
  inputs: readonly WikiCitationDto[],
  previous: readonly WikiStoredSection[],
  next: readonly WikiStoredSection[],
) {
  const visible = new Set(
    next.flatMap(({ citations }) => citations.map(wikiCitationKey)),
  );
  const retained = new Map(
    inputs.map((source) => [wikiCitationKey(source), source]),
  );
  for (const { citations } of previous) {
    for (const source of citations) {
      const key = wikiCitationKey(source);
      if (!visible.has(key)) retained.set(key, source);
    }
  }
  if (retained.size > maxRetainedWikiSources)
    throw new BadRequestException(
      'Rebuild the Wiki page before adding more source dependencies',
    );
  return [...retained.values()];
}
