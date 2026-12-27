import { describe, expect, it, vi } from 'vitest';
vi.mock('../documents/entities/document.entity', () => ({
  Document: class {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED' },
}));
import { IndexGenerationStore } from './index-generation.store';

const snapshot = {
  id: 'doc',
  version: 2,
  contentId: 'body',
  status: 'PUBLISHED',
};
function fixture(current: any = snapshot) {
  const manager = {
    findOne: vi.fn().mockResolvedValue(current),
    query: vi.fn().mockResolvedValue([{ generation: 'gen' }]),
  };
  const source = {
    transaction: vi.fn(async (work) => work(manager)),
    getRepository: () => ({ findOneBy: vi.fn().mockResolvedValue(current) }),
    query: vi.fn().mockResolvedValue([{ generation: 'gen' }]),
  };
  return { store: new IndexGenerationStore(source as any), manager, source };
}
describe('IndexGenerationStore', () => {
  it.each([0, -1, NaN, undefined, 1.5])(
    'rejects malformed message versions: %s',
    async (version) => {
      await expect(
        fixture().store.capture('doc', version as number),
      ).rejects.toThrow('positive integer version');
    },
  );
  it.each([
    null,
    { ...snapshot, status: 'DRAFT' },
    { ...snapshot, version: 3 },
  ])('skips missing or stale source: %j', async (current) => {
    expect(await fixture(current).store.capture('doc', 2)).toBeNull();
  });
  it.each([
    null,
    { ...snapshot, status: 'DRAFT' },
    { ...snapshot, version: 3 },
    { ...snapshot, contentId: 'other' },
  ])('rejects a build that became obsolete: %j', async (current) => {
    const { store, manager } = fixture(current);
    expect(await store.activate(snapshot as any, 'rag', 'gen')).toBe(false);
    expect(manager.query).not.toHaveBeenCalled();
  });
  it('locks the current document and never overwrites a tombstone', async () => {
    const { store, manager } = fixture();
    expect(await store.activate(snapshot as any, 'kg', 'gen')).toBe(true);
    expect(manager.findOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
    );
    expect(manager.query.mock.calls[0][0]).toContain(
      'NOT kh_index_head.deleted',
    );
    manager.query.mockResolvedValueOnce([]);
    expect(await store.activate(snapshot as any, 'kg', 'gen')).toBe(false);
  });
  it('selects only published current-version heads restricted by visibility', async () => {
    const { store, source } = fixture();
    expect(await store.active('rag', [])).toEqual([]);
    expect(source.query).not.toHaveBeenCalled();
    expect(await store.active('rag', ['doc'])).toEqual(['gen']);
    expect(source.query.mock.calls[0][0]).toContain('d.version = h.version');
    expect(source.query.mock.calls[0][1]).toEqual(['rag', ['doc']]);
  });
  it('persists three deletion fences with the callers transaction', async () => {
    const { store, manager } = fixture();
    await store.tombstone(manager as any, 'doc', 2);
    expect(manager.query.mock.calls.map((call) => call[1])).toEqual([
      ['doc', 'search', 2],
      ['doc', 'rag', 2],
      ['doc', 'kg', 2],
    ]);
    expect(manager.query.mock.calls[0][0]).toContain('generation = NULL');
  });
  it('binds active generations to authorized document/version pairs and fails closed for an empty scope', async () => {
    const { store, source } = fixture();
    expect(await store.active('search', ['doc'], [])).toEqual([]);
    expect(source.query).not.toHaveBeenCalled();
    const scope = [{ documentId: 'doc', version: 2 }];
    expect(await store.active('search', ['doc'], scope)).toEqual(['gen']);
    expect(source.query.mock.calls[0][1]).toEqual([
      'search',
      ['doc'],
      JSON.stringify(scope),
    ]);
    expect(source.query.mock.calls[0][0]).toContain(
      'authorized.version = h.version',
    );
    expect(source.query.mock.calls[0][0]).toContain(
      'authorized."documentId" = h.document_id',
    );
    source.query.mockRejectedValueOnce(new Error('scope read failed'));
    await expect(store.active('kg', ['doc'], scope)).rejects.toThrow(
      'scope read failed',
    );
  });
});

describe('document release index completion', () => {
  function releaseFixture() {
    const f = fixture();
    const release = {
      document_id: 'doc',
      base_version: 2,
      content_id: 'candidate',
      state: 'BUILDING',
      search_generation: 'search-gen',
      rag_generation: 'rag-gen',
      kg_generation: null as string | null,
      reviewed_by: 'admin',
      wiki_drafts: [{ pageId: 'wiki', revision: 2, stateVersion: 4 }],
    };
    const releases = {
      find: vi.fn().mockResolvedValue(release),
      stage: vi.fn(async (_manager, _release, pipeline, generation) => {
        if (pipeline === 'kg') release.kg_generation = generation;
      }),
      remove: vi.fn(),
    };
    const proofs = { activation: vi.fn() };
    const retention = { activated: vi.fn() };
    const outbox = { enqueue: vi.fn() };
    const manager = Object.assign(f.manager, { save: vi.fn() });
    const store = new IndexGenerationStore(
      f.source as any,
      retention as any,
      proofs as any,
      releases as any,
      outbox as any,
    );
    manager.findOne.mockImplementation(async () => ({ ...snapshot }));
    return { store, manager, release, releases, proofs, retention, outbox };
  }

  it('allows only a matching worker message to capture an approved candidate', async () => {
    const f = releaseFixture();
    expect(await f.store.capture('doc', 3)).toBeNull();
    expect(await f.store.capture('doc', 3, 'different')).toBeNull();
    expect(await f.store.capture('doc', 3, 'candidate')).toMatchObject({
      version: 3,
      contentId: 'candidate',
    });
    f.releases.find.mockResolvedValue(undefined);
    expect(await f.store.capture('doc', 3, 'candidate')).toBeNull();
  });

  it('stages partial builds without changing any current heads', async () => {
    const f = releaseFixture();
    const candidate = (await f.store.capture('doc', 3, 'candidate'))!;
    expect(await f.store.activate(candidate, 'search', 'search-gen')).toBe(
      true,
    );
    expect(f.releases.stage).toHaveBeenCalledWith(
      f.manager,
      f.release,
      'search',
      'search-gen',
    );
    expect(f.manager.query).not.toHaveBeenCalled();
    expect(f.manager.save).not.toHaveBeenCalled();
    expect(f.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('verifies the staged vector when the final pipeline completes and publishes all heads together', async () => {
    const f = releaseFixture();
    const candidate = (await f.store.capture('doc', 3, 'candidate'))!;
    expect(await f.store.activate(candidate, 'kg', 'kg-gen')).toBe(true);
    expect(f.proofs.activation).toHaveBeenCalledWith(
      f.manager,
      expect.objectContaining({
        version: 3,
        contentId: 'candidate',
        generation: 'rag-gen',
      }),
    );
    expect(f.manager.query.mock.calls.map((call) => call[1])).toEqual([
      ['doc', 'search', 'search-gen', 3],
      ['doc', 'rag', 'rag-gen', 3],
      ['doc', 'kg', 'kg-gen', 3],
    ]);
    expect(f.manager.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ version: 3, contentId: 'candidate' }),
    );
    expect(f.releases.remove).toHaveBeenCalledWith(f.manager, 'doc');
    expect(f.outbox.enqueue).toHaveBeenCalledExactlyOnceWith(
      f.manager,
      'wiki.release.draft',
      expect.objectContaining({
        documentId: 'doc',
        contentId: 'candidate',
        version: 3,
        selection: f.release.wiki_drafts[0],
      }),
    );
  });

  it('leaves current heads untouched when the vector route proof no longer matches', async () => {
    const f = releaseFixture();
    const candidate = (await f.store.capture('doc', 3, 'candidate'))!;
    f.proofs.activation.mockRejectedValue(new Error('vector route changed'));
    await expect(f.store.activate(candidate, 'kg', 'kg-gen')).rejects.toThrow(
      'vector route changed',
    );
    expect(f.manager.query).not.toHaveBeenCalled();
    expect(f.manager.save).not.toHaveBeenCalled();
    expect(f.releases.remove).not.toHaveBeenCalled();
  });
});
