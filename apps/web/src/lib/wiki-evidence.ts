import type { HybridSearchItem, WikiCitation } from '@/lib/api';

export function wikiCitationKey({ documentId, reference }: WikiCitation) {
  return JSON.stringify([
    documentId,
    reference.version,
    reference.contentId,
    reference.generation,
    reference.chunkIndex,
  ]);
}

export type WikiEvidence = WikiCitation & { title: string; content: string };

export function collectWikiEvidence(items: HybridSearchItem[]) {
  const results = new Map<string, WikiEvidence>();
  for (const { documentId, sourceReference, title, content } of items) {
    if (!sourceReference || !content) continue;
    const evidence = { documentId, reference: sourceReference, title, content };
    results.set(wikiCitationKey(evidence), evidence);
  }
  return [...results.values()];
}
