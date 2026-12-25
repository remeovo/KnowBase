import { ConflictException } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import type { AuthUser } from '../../auth/auth.types';
vi.mock('./github-markdown-document.service', () => ({
  GitHubMarkdownDocumentService: class {},
}));
import { GitHubMarkdownSyncService } from './github-markdown-sync.service';

const actor = { id: 'admin' } as AuthUser;
const workspace_id = 'organization';
const lease = 'owned-run';
const unchanged = { path: 'stable.md', blob: 'stable' };
const changed = { path: 'changed.md', blob: 'new' };
const removed = {
  path: 'removed.md',
  blob: 'removed',
  document_id: 'removed',
  removed: false,
};
function fixture() {
  const github = {
    snapshot: vi
      .fn()
      .mockResolvedValue({ commit: 'next', files: [unchanged, changed] }),
    markdown: vi.fn().mockResolvedValue('# New version'),
  };
  const sources = {
    begin: vi.fn().mockResolvedValue({
      workspace_id,
      lease,
      repository: 'owner/repo',
      directory: '',
    }),
    files: vi
      .fn()
      .mockResolvedValue([
        { ...unchanged, document_id: 'stable', removed: false },
        { ...changed, blob: 'old', document_id: 'changed', removed: false },
        removed,
      ]),
    end: vi.fn(),
  };
  const documents = {
    apply: vi.fn().mockResolvedValue('updated'),
    withdraw: vi.fn(),
  };
  return {
    github,
    sources,
    documents,
    service: new GitHubMarkdownSyncService(
      github as any,
      sources as any,
      documents as any,
    ),
  };
}

it('downloads only changed blobs, withdraws absent paths and records the completed run', async () => {
  const f = fixture();
  const result = await f.service.sync(actor);
  expect(f.github.markdown).toHaveBeenCalledExactlyOnceWith(
    'owner/repo',
    'new',
    expect.any(AbortSignal),
  );
  expect(f.documents.withdraw).toHaveBeenCalledExactlyOnceWith(
    actor,
    lease,
    removed,
  );
  expect(f.documents.apply).toHaveBeenCalledExactlyOnceWith(
    actor,
    lease,
    changed,
    '# New version',
    expect.objectContaining({ document_id: 'changed' }),
  );
  expect(result).toMatchObject({
    updated: 1,
    withdrawn: 1,
    unchanged: 1,
    conflicts: [],
  });
  expect(f.sources.end).toHaveBeenCalledWith(workspace_id, lease, result);
});

it('does not change any publication when GitHub cannot provide a complete snapshot', async () => {
  const f = fixture();
  f.github.markdown.mockRejectedValueOnce(new Error('upstream failed'));
  await expect(f.service.sync(actor)).rejects.toThrow('upstream failed');
  expect(f.documents.withdraw).not.toHaveBeenCalled();
  expect(f.documents.apply).not.toHaveBeenCalled();
  expect(f.sources.end).toHaveBeenCalledWith(workspace_id, lease, undefined);
});

it('reports a pending local review without treating it as an applied blob', async () => {
  const f = fixture();
  f.documents.apply.mockRejectedValueOnce(
    new ConflictException({ code: 'GITHUB_DOCUMENT_REVIEW_PENDING' }),
  );
  await expect(f.service.sync(actor)).resolves.toMatchObject({
    updated: 0,
    conflicts: ['changed.md'],
  });
});
