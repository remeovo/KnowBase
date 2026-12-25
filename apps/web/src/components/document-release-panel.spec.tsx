// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { DocumentReleasePanel } from './document-release-panel';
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
