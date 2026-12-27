import { describe, expect, it, vi } from 'vitest';
vi.mock('../entities/document.entity', () => ({
  Document: class {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED', DRAFT: 'DRAFT' },
}));
vi.mock('../document-content.store', () => ({
  DocumentContentStore: class {},
}));
vi.mock('../document-pipeline.publisher', () => ({
  DocumentPipelinePublisher: class {},
}));
vi.mock('../ingestion/parse-task.store', () => ({ ParseTaskStore: class {} }));
import { DocumentReleaseService } from './document-release.service';
import type { AuthUser } from '../../auth/auth.types';
import type { DocumentRelease } from '../../indexing/document-release.store';

const user = { id: 'owner' } as AuthUser;
const input = { markdown: '800 元', baseVersion: 2 };
const pending = {
  base_version: 2,
  content_id: 'draft',
  state: 'PENDING_REVIEW',
} as DocumentRelease;

function fixture() {
  const document = {
    id: 'doc',
    version: 2,
    contentId: 'published',
    status: 'PUBLISHED',
  };
  const manager = {
    findOne: vi.fn().mockResolvedValue(document),
    save: vi.fn(),
  };
  const source = { transaction: vi.fn(async (work) => work(manager)) };
  const access = { assertCanEdit: vi.fn(), assertCanReview: vi.fn() };
  const releases = {
    find: vi.fn(),
    insertDraft: vi.fn(),
    submit: vi.fn(),
    remove: vi.fn(),
    review: vi.fn(),
    discard: vi.fn(),
  };
  const content = {
    create: vi.fn().mockResolvedValue(undefined),
    deleteByContentId: vi.fn().mockResolvedValue(undefined),
  };
  const publisher = { publishRevision: vi.fn() };
  const parseTasks = { invalidate: vi.fn() };
  const wikiImpact = { selectedAreCurrent: vi.fn().mockResolvedValue(true) };
  const service = new DocumentReleaseService(
    source as any,
    access as any,
    releases as any,
    content as any,
    publisher as any,
    parseTasks as any,
    wikiImpact as any,
  );
  return {
    document,
    manager,
    source,
    access,
    releases,
    content,
    publisher,
    wikiImpact,
    service,
  };
}

describe('document release commands', () => {
  it('saves a separate candidate body without editing the published document', async () => {
    const f = fixture();
    const result = await f.service.save('doc', input, user);
    expect(result.version).toBe(3);
    expect(f.content.create).toHaveBeenCalledWith(
      expect.objectContaining({
        version: 3,
        markdown: '800 元',
        contentId: result.contentId,
      }),
    );
    expect(f.releases.insertDraft).toHaveBeenCalledWith(
      f.manager,
      f.document,
      result.contentId,
    );
    expect(f.manager.save).not.toHaveBeenCalled();
    expect(f.document.contentId).toBe('published');
  });

  it('rejects empty content and stale edits without writing to MongoDB', async () => {
    const f = fixture();
    await expect(
      f.service.save('doc', { ...input, markdown: ' ' }, user),
    ).rejects.toMatchObject({ status: 400 });
    f.releases.find.mockResolvedValue({ ...pending, state: 'DRAFT' });
    await expect(f.service.save('doc', input, user)).rejects.toMatchObject({
      status: 409,
    });
    expect(f.content.create).not.toHaveBeenCalled();
  });

  it('cleans the new body when draft persistence fails and preserves the current draft', async () => {
    const f = fixture();
    f.releases.find.mockResolvedValue({ ...pending, state: 'DRAFT' });
    f.releases.insertDraft.mockRejectedValue(new Error('write failed'));
    await expect(
      f.service.save('doc', { ...input, contentId: 'draft' }, user),
    ).rejects.toThrow('write failed');
    expect(f.content.deleteByContentId).toHaveBeenCalledExactlyOnceWith(
      f.content.create.mock.calls[0][0].contentId,
    );
    expect(f.content.deleteByContentId).not.toHaveBeenCalledWith('draft');
  });

  it('rolls back the imported submission and removes its new body if the mapping fails', async () => {
    const f = fixture();
    const record = vi.fn().mockRejectedValue(new Error('source lease expired'));
    await expect(f.service.save('doc', input, user, record)).rejects.toThrow(
      'source lease expired',
    );
    const contentId = f.content.create.mock.calls[0][0].contentId;
    expect(f.releases.submit).toHaveBeenCalledExactlyOnceWith(f.manager, 'doc');
    expect(record).toHaveBeenCalledExactlyOnceWith(f.manager, contentId);
    expect(f.content.deleteByContentId).toHaveBeenCalledExactlyOnceWith(
      contentId,
    );
    expect(f.document.contentId).toBe('published');
  });

  it('preserves referenced bodies if the commit outcome is unknown', async () => {
    const f = fixture();
    f.source.transaction.mockImplementationOnce(async (work) => {
      await work(f.manager);
      throw new Error('connection lost during commit');
    });
    await expect(f.service.save('doc', input, user)).rejects.toThrow(
      'connection lost',
    );
    expect(f.content.deleteByContentId).not.toHaveBeenCalled();
  });

  it('removes an unapproved body only after discard commits', async () => {
    const f = fixture();
    f.releases.find.mockResolvedValue(pending);
    await f.service.discard('doc', 'draft', user);
    expect(f.releases.discard).toHaveBeenCalledWith(f.manager, 'doc');
    expect(f.content.deleteByContentId).toHaveBeenCalledExactlyOnceWith(
      'draft',
    );
    f.content.deleteByContentId.mockClear();
    f.releases.find.mockResolvedValue({ ...pending, state: 'BUILDING' });
    await f.service.discard('doc', 'draft', user);
    expect(f.access.assertCanReview).toHaveBeenCalledWith(user);
    expect(f.content.deleteByContentId).not.toHaveBeenCalled();
  });

  it('queues the reviewed candidate in the same transaction and leaves the old version published', async () => {
    const f = fixture();
    f.releases.find.mockResolvedValue(pending);
    await f.service.review('doc', { contentId: 'draft', approved: true }, user);
    expect(f.releases.review).toHaveBeenCalledWith(
      f.manager,
      'doc',
      'owner',
      null,
      [],
    );
    expect(f.publisher.publishRevision).toHaveBeenCalledWith(
      expect.objectContaining({ version: 3, contentId: 'draft' }),
      f.manager,
    );
    expect(f.manager.save).not.toHaveBeenCalled();
    expect(f.document).toMatchObject({ version: 2, contentId: 'published' });
  });
  it('rejects a changed selection before writing the review or enqueueing indexing', async () => {
    const f = fixture();
    f.releases.find.mockResolvedValue(pending);
    f.wikiImpact.selectedAreCurrent.mockResolvedValue(false);
    const wikiDrafts = [{ pageId: 'page', revision: 2, stateVersion: 3 }];
    await expect(
      f.service.review(
        'doc',
        { contentId: 'draft', approved: true, wikiDrafts },
        user,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(f.wikiImpact.selectedAreCurrent).toHaveBeenCalledWith(
      f.manager,
      expect.objectContaining({
        documentId: 'doc',
        version: 2,
        contentId: 'published',
      }),
      wikiDrafts,
    );
    expect(f.releases.review).not.toHaveBeenCalled();
    expect(f.publisher.publishRevision).not.toHaveBeenCalled();
  });
});
