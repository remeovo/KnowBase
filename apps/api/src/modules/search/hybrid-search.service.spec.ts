import { describe, expect, it, vi } from 'vitest';
import { HybridSearchService } from './hybrid-search.service';
import { RerankService } from '../retrieval/rerank/rerank.service';
import { HybridRerankService } from '../retrieval/rerank/hybrid-rerank.service';
import { BgeHttpService } from '../retrieval/rerank/bge-http.service';
import { ConfigService } from '@nestjs/config';
import { RagQueryService } from '../rag/rag-query.service';
import { RecallUnavailable } from '../rag/recall-unavailable';

const reranker = () =>
  new HybridRerankService(
    new RerankService(),
    new BgeHttpService(new ConfigService({ RAG_RERANKER: 'rule' })),
  );

const chunk = (chunkId: string, score: number) => ({
  chunkId,
  documentId: chunkId,
  documentVersion: 1,
  chunkIndex: 0,
  content: '正文证据',
  score,
  document: { title: 'Title', category: null, team: null, tags: [] },
});

describe('HybridSearchService', () => {
  it('passes the same identity to both chunk routes and selects the final budget after merging', async () => {
    const ragQuery = {
      searchKeywordChunks: vi
        .fn()
        .mockResolvedValue({ items: [chunk('a', 10), chunk('b', 5)] }),
      search: vi
        .fn()
        .mockResolvedValue({ items: [chunk('a', 0.9), chunk('c', 0.8)] }),
    };
    const service = new HybridSearchService(ragQuery as any, reranker());
    const user = { id: 'user', role: 'MEMBER' as const, team: 'team' };
    const result = await service.search({ query: '  证据  ', topK: 2 }, user);
    expect(result).toMatchObject({ query: '证据', topK: 2 });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({
      chunkId: 'a',
      content: '正文证据',
      sources: ['keyword', 'semantic'],
    });
    for (const route of [ragQuery.search, ragQuery.searchKeywordChunks]) {
      expect(route).toHaveBeenCalledWith(
        { query: '证据', topK: 6 },
        user,
        expect.any(AbortSignal),
      );
    }
  });

  it('keeps usable keyword-only bodies when semantic retrieval returns no candidates', async () => {
    const service = new HybridSearchService(
      {
        searchKeywordChunks: vi
          .fn()
          .mockResolvedValue({ items: [chunk('a', 10)] }),
        search: vi.fn().mockResolvedValue({ items: [] }),
      } as any,
      reranker(),
    );
    expect(
      (await service.search({ query: '证据', topK: 1 })).items[0],
    ).toMatchObject({ content: '正文证据', sources: ['keyword'] });
  });

  it('bounds expanded route budgets even at the largest public TopK', async () => {
    const ragQuery = {
      searchKeywordChunks: vi.fn().mockResolvedValue({ items: [] }),
      search: vi.fn().mockResolvedValue({ items: [] }),
    };
    const result = await new HybridSearchService(
      ragQuery as any,
      reranker(),
    ).search({ query: '证据', topK: 20 });
    expect(result).toEqual({ query: '证据', topK: 20, items: [] });
    for (const route of [ragQuery.search, ragQuery.searchKeywordChunks]) {
      expect(route).toHaveBeenCalledWith(
        { query: '证据', topK: 60 },
        undefined,
        expect.any(AbortSignal),
      );
    }
  });

  it('surfaces route failures and does not return unvalidated fallback metadata', async () => {
    const service = new HybridSearchService(
      {
        searchKeywordChunks: vi
          .fn()
          .mockRejectedValue(new Error('index unavailable')),
        search: vi.fn().mockResolvedValue({ items: [] }),
      } as any,
      reranker(),
    );
    await expect(service.search({ query: '证据', topK: 1 })).rejects.toThrow(
      'index unavailable',
    );
  });

  it.each(['embedding', 'semantic index', 'keyword index'] as const)(
    'uses authorized current evidence when the %s fails',
    async (dependency) => {
      const user = { id: 'user', role: 'MEMBER' as const, team: 'team' };
      const indexItems = [
        {
          ...chunk('valid', 1),
          id: 'valid',
          version: 2,
          generation: 'current',
        },
        { ...chunk('old', 2), id: 'old', documentId: 'valid', version: 1 },
        { ...chunk('hidden', 3), id: 'hidden', version: 2 },
        {
          ...chunk('blank', 20),
          id: 'blank',
          documentId: 'valid',
          version: 2,
          content: ' ',
        },
      ];
      const embedding = { embedQuery: vi.fn().mockResolvedValue([1]) };
      const index = {
        searchKeywordChunks: vi.fn().mockResolvedValue(indexItems),
        searchChunks: vi.fn().mockResolvedValue(indexItems),
      };
      const documents = {
        findVisiblePublishedIds: vi.fn().mockResolvedValue(['valid']),
        findPublishedByIds: vi.fn().mockResolvedValue([
          {
            ...chunk('valid', 1).document,
            id: 'valid',
            version: 2,
            contentId: 'body',
          },
        ]),
      };
      const failing = {
        embedding: embedding.embedQuery,
        'semantic index': index.searchChunks,
        'keyword index': index.searchKeywordChunks,
      }[dependency];
      failing.mockRejectedValue(new Error('dependency offline'));
      const search = new HybridSearchService(
        new RagQueryService(embedding as any, index as any, documents as any),
        reranker(),
      );
      const result = await search.search({ query: '证据', topK: 3 }, user);
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        chunkId: 'valid',
        sources: [dependency === 'keyword index' ? 'semantic' : 'keyword'],
        sourceReference: {
          version: 2,
          contentId: 'body',
          generation: 'current',
        },
      });
      expect(documents.findPublishedByIds).toHaveBeenCalledWith(
        ['valid', 'valid', 'hidden', 'valid'],
        user,
      );
    },
  );

  it.each(['empty', 'blank', 'failed'] as const)(
    'returns 503 when the remaining route is %s',
    async (remaining) => {
      const semantic = vi.fn().mockRejectedValue(new RecallUnavailable());
      const keyword = vi.fn().mockResolvedValue({
        items:
          remaining === 'blank' ? [{ ...chunk('a', 1), content: ' ' }] : [],
      });
      if (remaining === 'failed')
        keyword.mockRejectedValue(new RecallUnavailable());
      const service = new HybridSearchService(
        { searchKeywordChunks: keyword, search: semantic } as any,
        reranker(),
      );
      await expect(
        service.search({ query: '证据', topK: 1 }),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'RETRIEVAL_UNAVAILABLE' },
      });
    },
  );

  it('keeps permission and validation errors visible even with evidence from the other route', async () => {
    const failure = new Error('metadata permission check unavailable');
    const service = new HybridSearchService(
      {
        searchKeywordChunks: vi
          .fn()
          .mockResolvedValue({ items: [chunk('a', 1)] }),
        search: vi.fn().mockRejectedValue(failure),
      } as any,
      reranker(),
    );
    await expect(service.search({ query: '证据', topK: 1 })).rejects.toBe(
      failure,
    );
  });

  it.each(['keyword', 'semantic', 'neither'] as const)(
    'finishes after five seconds with %s evidence when a route stalls',
    async (available) => {
      vi.useFakeTimers();
      try {
        const stalled: AbortSignal[] = [];
        const hang = vi.fn((_input, _user, signal: AbortSignal) => {
          stalled.push(signal);
          return new Promise<never>(() => {});
        });
        const ready = vi.fn().mockResolvedValue({ items: [chunk('a', 1)] });
        const service = new HybridSearchService(
          {
            searchKeywordChunks: available === 'keyword' ? ready : hang,
            search: available === 'semantic' ? ready : hang,
          } as any,
          reranker(),
        );
        const result = service.search({ query: '证据', topK: 1 });
        const assertion =
          available === 'neither'
            ? expect(result).rejects.toMatchObject({ status: 503 })
            : expect(result).resolves.toMatchObject({
                items: [{ chunkId: 'a', sources: [available] }],
              });
        await vi.advanceTimersByTimeAsync(4999);
        expect(stalled).toHaveLength(available === 'neither' ? 2 : 1);
        expect(stalled.every((signal) => !signal.aborted)).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        await assertion;
        expect(stalled.every((signal) => signal.aborted)).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
