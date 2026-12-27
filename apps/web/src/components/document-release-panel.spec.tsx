// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DocumentReleasePanel } from './document-release-panel';
import { createApiError } from '@/lib/api-error';
import { documentFixture } from '@/test-fixtures/document';
import {
  documentReleaseApi,
  type DocumentRelease,
} from '@/lib/document-release-api';

vi.mock('@/lib/document-release-api', () => ({
  documentReleaseApi: {
    read: vi.fn(),
    save: vi.fn(),
    review: vi.fn(),
    impact: vi.fn(),
    change: vi.fn(),
  },
}));
const doc = documentFixture({ status: 'PUBLISHED', version: 2 });
const draft: DocumentRelease = {
  contentId: 'draft',
  baseVersion: 2,
  version: 3,
  markdown: '报销上限 800 元',
  state: 'DRAFT',
  rejectionReason: null,
  readyPipelines: [],
  failedPipelines: [],
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('saves and submits a draft while displaying the current published version', async () => {
  vi.mocked(documentReleaseApi.read)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(draft)
    .mockResolvedValue({ ...draft, state: 'PENDING_REVIEW' });
  render(<DocumentReleasePanel doc={doc} admin={false} onRefresh={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: '编辑正文' }));
  fireEvent.change(screen.getByRole('textbox', { name: '新版正文' }), {
    target: { value: draft.markdown },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存新版草稿' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(documentReleaseApi.save).toHaveBeenCalledWith(
    doc.id,
    2,
    draft.markdown,
    undefined,
  );
  fireEvent.click(await screen.findByRole('button', { name: '提交新版审核' }));
  await screen.findByText('新版 v3 · 待审核');
  expect(documentReleaseApi.change).toHaveBeenCalledWith(
    doc.id,
    'submit',
    'draft',
  );
  expect(screen.getByText('当前发布 · v2')).toBeDefined();
  expect(screen.queryByRole('button', { name: '通过并构建索引' })).toBeNull();
});

it('shows the current version and failed pipeline while letting the administrator retry', async () => {
  vi.mocked(documentReleaseApi.read).mockResolvedValue({
    ...draft,
    state: 'BUILDING',
    readyPipelines: ['search', 'rag'],
    failedPipelines: ['kg'],
  });
  render(<DocumentReleasePanel doc={doc} admin onRefresh={vi.fn()} />);
  expect(await screen.findByText('图谱 · 失败')).toBeDefined();
  expect(screen.getByText('当前发布 · v2')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '重试索引' }));
  await waitFor(() =>
    expect(documentReleaseApi.change).toHaveBeenCalledWith(
      doc.id,
      'retry',
      'draft',
    ),
  );
});

const releaseImpact = {
  baseVersion: 2,
  version: 3,
  pages: [{ id: 'guide', title: '新人报销指南', revision: 4 }],
  hasMore: false,
};

async function startApproval() {
  vi.mocked(documentReleaseApi.read).mockResolvedValue({
    ...draft,
    state: 'PENDING_REVIEW',
  });
  render(
    <MemoryRouter>
      <DocumentReleasePanel doc={doc} admin onRefresh={vi.fn()} />
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: '通过并构建索引' }),
  );
}

it('previews affected pages and waits for confirmation before approving the checked draft', async () => {
  vi.mocked(documentReleaseApi.impact).mockResolvedValue(releaseImpact);
  await startApproval();
  await screen.findByRole('dialog', { name: '新版发布影响' });
  expect(screen.getByText(/v3 的索引生效后/)).toBeDefined();
  const wikiLink = screen.getByRole('link', { name: '新人报销指南' });
  expect(wikiLink.getAttribute('href')).toBe('/wiki/pages/guide');
  expect(wikiLink.getAttribute('target')).toBeNull();
  expect(documentReleaseApi.impact).toHaveBeenCalledWith(
    doc.id,
    draft.contentId,
    expect.any(AbortSignal),
  );
  expect(documentReleaseApi.review).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '返回审核' }));
  expect(documentReleaseApi.review).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '通过并构建索引' }));
  fireEvent.click(await screen.findByRole('button', { name: '继续构建索引' }));
  await waitFor(() =>
    expect(documentReleaseApi.review).toHaveBeenCalledExactlyOnceWith(
      doc.id,
      draft.contentId,
      true,
    ),
  );
});

it('keeps the original approval flow when the preview has no visible pages', async () => {
  vi.mocked(documentReleaseApi.impact).mockResolvedValue({
    ...releaseImpact,
    pages: [],
  });
  await startApproval();
  await waitFor(() =>
    expect(documentReleaseApi.review).toHaveBeenCalledExactlyOnceWith(
      doc.id,
      draft.contentId,
      true,
    ),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows a stale preview error without approving the replaced draft', async () => {
  vi.mocked(documentReleaseApi.impact).mockRejectedValue(
    createApiError('CONFLICT', { status: 409 }),
  );
  await startApproval();
  expect(await screen.findByText('暂时无法检查影响')).toBeDefined();
  expect(screen.getByRole('button', { name: '刷新状态' })).toBeDefined();
  expect(screen.queryByRole('button', { name: '继续构建索引' })).toBeNull();
  expect(documentReleaseApi.review).not.toHaveBeenCalled();
});
