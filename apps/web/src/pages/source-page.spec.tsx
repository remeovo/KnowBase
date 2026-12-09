/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { documentsApi } from '@/lib/api';
import { createApiError } from '@/lib/api-error';
import { sourceHref } from '@/lib/source-href';
import { SourcePage } from './source-page';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const href = sourceHref('doc', 2, {
  version: 2,
  contentId: 'body',
  generation: 'gen',
  chunkIndex: 0,
});
const source = {
  title: 'Document',
  version: 2,
  storageKey: 'original/fixture.pdf',
  mimeType: 'application/pdf',
};

function openSource() {
  render(
    <MemoryRouter initialEntries={[href]}>
      <Link to="/sources/other?version=1">另一个来源</Link>
      <Link to={href}>返回原引用</Link>
      <Routes>
        <Route path="/sources/:id" element={<SourcePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('source links', () => {
  it('shows the captured anchor with the excerpt of the cited version', async () => {
    vi.spyOn(documentsApi, 'resolveSource').mockResolvedValue({
      ...source,
      storageKey: 'original/returns.websnapshot',
      mimeType: 'application/json',
      location: { kind: 'web-snapshot', anchor: 'terms' },
      excerpt: '签收后 7 天内可以提交申请。',
    });
    vi.spyOn(documentsApi, 'resourceAccess').mockResolvedValue({
      url: '/snapshot-ticket',
      expiresInSeconds: 60,
    });
    openSource();
    await screen.findByText('v2 · 网页快照 · #terms');
    await screen.findByText('签收后 7 天内可以提交申请。');
  });

  it('uses the authorized reference and opens the indicated PDF page', async () => {
    const resolve = vi
      .spyOn(documentsApi, 'resolveSource')
      .mockResolvedValue({ ...source, location: { kind: 'pdf', page: 2 } });
    vi.spyOn(documentsApi, 'resourceAccess').mockResolvedValue({
      url: '/ticket',
      expiresInSeconds: 60,
    });
    openSource();
    await screen.findByText('v2 · 第 2 页');
    expect(
      screen
        .getByRole('link', { name: '查看文档与解析证据' })
        .getAttribute('href'),
    ).toBe('/documents/doc');
    expect(resolve).toHaveBeenCalledWith(
      'doc',
      '?version=2&contentId=body&generation=gen&chunkIndex=0',
      expect.anything(),
    );
    expect((await screen.findByTitle('原件')).getAttribute('src')).toBe(
      '/ticket#page=2',
    );
  });

  it('opens either physical page of a corrected row', async () => {
    vi.spyOn(documentsApi, 'resolveSource').mockResolvedValue({
      ...source,
      location: { kind: 'pdf', page: 2, continuationPages: [3] },
    });
    vi.spyOn(documentsApi, 'resourceAccess').mockResolvedValue({
      url: '/ticket',
      expiresInSeconds: 60,
    });
    openSource();
    await screen.findByText('v2 · 第 2、3 页');
    const file = await screen.findByTitle('原件');
    expect(file.getAttribute('src')).toBe('/ticket#page=2');
    fireEvent.click(screen.getByRole('button', { name: '第 3 页' }));
    expect(file.getAttribute('src')).toBe('/ticket#page=3');
  });

  it('reports a stale source without requesting an object ticket', async () => {
    vi.spyOn(documentsApi, 'resolveSource').mockRejectedValue(
      createApiError('CONFLICT'),
    );
    const ticket = vi.spyOn(documentsApi, 'resourceAccess');
    openSource();
    await screen.findByText('引用来源已更新，请重新检索或提问。');
    expect(ticket).not.toHaveBeenCalled();
  });

  it('revalidates a revisited citation before showing its previous preview', async () => {
    const resolve = vi
      .spyOn(documentsApi, 'resolveSource')
      .mockResolvedValueOnce({ ...source, location: { kind: 'original' } })
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValueOnce(createApiError('FORBIDDEN'));
    const ticket = vi
      .spyOn(documentsApi, 'resourceAccess')
      .mockResolvedValue({
        url: '/ticket',
        expiresInSeconds: 60,
      });
    openSource();
    await screen.findByRole('heading', { name: 'Document' });
    fireEvent.click(screen.getByRole('link', { name: '另一个来源' }));
    const abandoned = resolve.mock.calls[1][2];
    fireEvent.click(screen.getByRole('link', { name: '返回原引用' }));
    expect(abandoned.aborted).toBe(true);
    expect(screen.queryByRole('heading', { name: 'Document' })).toBeNull();
    await screen.findByText('无法打开引用来源');
    expect(ticket).toHaveBeenCalledTimes(1);
  });

  it('retains document detail links for older results without revision data', () => {
    expect(sourceHref('doc')).toBe('/documents/doc');
  });
});
