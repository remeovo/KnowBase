import type { WikiCitationDto } from './wiki-draft.dto';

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
