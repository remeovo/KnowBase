import type { KnowledgeChunkInput } from './graph-extractor.types';
import { routeFacts, type RouteFact } from './route-facts';
import { hasUniqueRouteSupport, routeSupportProse } from './route-support';

const supportRadius = 2;
type IndexedRoute = Omit<RouteFact, 'supportQuote'> & {
  chunkId: string;
  supportQuote: string | null;
  supportChunkId: string | null;
};

export function routeIndexBindings(chunks: KnowledgeChunkInput[]) {
  const byIndex = new Map(chunks.map((chunk) => [chunk.chunkIndex, chunk]));
  const prose = new Map<string, string[]>();
  return chunks.flatMap((chunk) =>
    routeFacts(chunk.content).flatMap<IndexedRoute>((fact) => {
      const { supportQuote, ...relation } = fact;
      const base = { ...relation, chunkId: chunk.id };
      if (!supportQuote)
        return [{ ...base, supportQuote: null, supportChunkId: null }];
      const candidates = [];
      for (
        let index = chunk.chunkIndex - supportRadius;
        index <= chunk.chunkIndex + supportRadius;
        index++
      ) {
        const candidate = byIndex.get(index);
        if (
          !candidate ||
          candidate.documentId !== chunk.documentId ||
          candidate.version !== chunk.version
        )
          continue;
        if (!prose.has(candidate.id))
          prose.set(candidate.id, routeSupportProse(candidate.content));
        const blocks = prose.get(candidate.id)!;
        if (blocks.some((block) => block.includes(supportQuote)))
          candidates.push({ candidate, blocks });
      }
      if (
        candidates.length !== 1 ||
        !hasUniqueRouteSupport(candidates[0].blocks, supportQuote)
      )
        return [];
      return [
        { ...base, supportQuote, supportChunkId: candidates[0].candidate.id },
      ];
    }),
  );
}
