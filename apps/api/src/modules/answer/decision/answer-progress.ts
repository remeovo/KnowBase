import { HybridSearchItem } from '../../search/hybrid-search.service';
// Query identity ignores punctuation, but retains negation, numbers and all words.
export const queryKey = (query: string) =>
  query
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s\p{P}]/gu, '');
export const evidenceKey = (item: HybridSearchItem) =>
  JSON.stringify([
    item.documentId,
    item.documentVersion,
    item.chunkId,
    item.sourceReference,
    item.content,
  ]);
export class AnswerProgress {
  private readonly queries = new Set<string>();
  private readonly evidence = new Set<string>();
  recordQuery(query: string): boolean {
    const key = queryKey(query);
    if (!key || this.queries.has(key)) return false;
    this.queries.add(key);
    return true;
  }
  recordEvidence(items: HybridSearchItem[]): number {
    let added = 0;
    for (const item of items) {
      const key = evidenceKey(item);
      if (!this.evidence.has(key)) {
        this.evidence.add(key);
        added++;
      }
    }
    return added;
  }
}
