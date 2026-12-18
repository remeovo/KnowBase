/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { documentsApi, type ResolvedSource } from '@/lib/api';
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

  it.each<{ mimeType: string; location: ResolvedSource['location'] }>([
    {
      mimeType:
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      location: { kind: 'slide', slide: 3 },
    },
    {
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      location: { kind: 'sheet', sheet: '预算', cellRange: 'A4:C4' },
    },
    {
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      location: { kind: 'original' },
    },
  ])(
    'shows the excerpt and original for $location.kind citations',
    async ({ mimeType, location }) => {
      vi.spyOn(documentsApi, 'resolveSource').mockResolvedValue({
        ...source,
        mimeType,
        location,
        excerpt: '索引中的引用原文。',
      });
      vi.spyOn(documentsApi, 'resourceAccess').mockResolvedValue({
        url: '/office-ticket',
        expiresInSeconds: 60,
      });
      openSource();
      await screen.findByText('索引中的引用原文。');
      expect(
        (
          await screen.findByRole('link', { name: '下载原件核对' })
        ).getAttribute('href'),
      ).toBe('/office-ticket');
    },
  );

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
      excerpt: '跨页表格的原文。',
    });
    vi.spyOn(documentsApi, 'resourceAccess').mockResolvedValue({
      url: '/ticket',
      expiresInSeconds: 60,
    });
    openSource();
    await screen.findByText('v2 · 第 2、3 页');
    await screen.findByText('跨页表格的原文。');
    const file = await screen.findByTitle('原件');
    expect(file.getAttribute('src')).toBe('/ticket#page=2');
    fireEvent.click(screen.getByRole('button', { name: '第 3 页' }));
    expect(file.getAttribute('src')).toBe('/ticket#page=3');
  });

  it('opens a related image with its own ticket and reuses the original preview for image documents', async () => {
    const originalKey = 'original/flow.png';
    const image = {
      evidenceId: 'associated',
      mimeType: 'image/png',
      caption: '流程图',
      objectKey: 'assets/doc/flow.png',
      representation: 'original_image' as const,
    };
    vi.spyOn(documentsApi, 'resolveSource').mockResolvedValue({
      ...source,
      mimeType: image.mimeType,
      storageKey: originalKey,
      location: { kind: 'original' },
      images: [image, { ...image, objectKey: originalKey }],
      excerpt: '流程引用。',
    });
    const access = vi
      .spyOn(documentsApi, 'resourceAccess')
      .mockImplementation(async (key) => ({
        url: `/ticket/${key}`,
        expiresInSeconds: 60,
      }));
    openSource();
    expect(
      (await screen.findByRole('img', { name: '引用关联原图' })).getAttribute(
        'src',
      ),
    ).toBe(`/ticket/${image.objectKey}`);
    await screen.findByRole('img', { name: '原件' });
    expect(access).toHaveBeenCalledTimes(2);
    await screen.findByText('流程引用。');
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
      .mockResolvedValueOnce({
        ...source,
        location: { kind: 'original' },
        excerpt: '先前授权的原文。',
      })
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValueOnce(createApiError('FORBIDDEN'));
    const ticket = vi.spyOn(documentsApi, 'resourceAccess').mockResolvedValue({
      url: '/ticket',
      expiresInSeconds: 60,
    });
    openSource();
    await screen.findByText('先前授权的原文。');
    fireEvent.click(screen.getByRole('link', { name: '另一个来源' }));
    const abandoned = resolve.mock.calls[1][2];
    fireEvent.click(screen.getByRole('link', { name: '返回原引用' }));
    expect(abandoned.aborted).toBe(true);
    expect(screen.queryByRole('heading', { name: 'Document' })).toBeNull();
    await screen.findByText('无法打开引用来源');
    expect(screen.queryByRole('region', { name: '引用原文片段' })).toBeNull();
    expect(ticket).toHaveBeenCalledTimes(1);
  });

  it('retains document detail links for older results without revision data', () => {
    expect(sourceHref('doc')).toBe('/documents/doc');
  });
});
