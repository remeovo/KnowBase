/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AnswerSourceImages } from './answer-source-images';
import { documentsApi, type AnswerCitation } from '@/lib/api';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const citation: AnswerCitation = {
  sourceId: 'S1',
  documentId: 'doc',
  documentVersion: 2,
  title: '流程说明',
  score: 1,
  sourceType: 'semantic',
  sourceReference: {
    version: 2,
    contentId: 'body',
    generation: 'gen',
    chunkIndex: 0,
  },
};
const image = {
  evidenceId: 'img',
  objectKey: 'assets/doc/image',
  mimeType: 'image/png',
  caption: '审批流程',
  page: 2,
  representation: 'original_image' as const,
};
const base = {
  title: '流程说明',
  version: 2,
  storageKey: 'original/doc/file',
  mimeType: 'application/pdf',
  location: { kind: 'pdf' as const, page: 2 },
};
it('shows only images resolved from actual cited authorized sources and obtains a scoped object ticket', async () => {
  const resolve = vi
    .spyOn(documentsApi, 'resolveSource')
    .mockResolvedValue({ ...base, images: [image] });
  const access = vi
    .spyOn(documentsApi, 'resourceAccess')
    .mockResolvedValue({ url: '/image-ticket', expiresInSeconds: 300 });
  render(
    <MemoryRouter>
      <AnswerSourceImages citations={[citation]} />
    </MemoryRouter>,
  );
  expect(
    (await screen.findByRole('img', { name: '引用关联原图' })).getAttribute(
      'src',
    ),
  ).toBe('/image-ticket');
  expect(access).toHaveBeenCalledWith(image.objectKey);
  expect(resolve).toHaveBeenCalledWith(
    'doc',
    '?version=2&contentId=body&generation=gen&chunkIndex=0',
    expect.anything(),
  );
  expect(screen.getByText('审批流程')).toBeTruthy();
  expect(screen.getByRole('link').getAttribute('href')).toContain(
    '/sources/doc?',
  );
});
it('does not guess images for graph paths, old version-only citations or empty results', async () => {
  const resolve = vi
    .spyOn(documentsApi, 'resolveSource')
    .mockResolvedValue(base);
  render(
    <MemoryRouter>
      <AnswerSourceImages
        citations={[
          { ...citation, sourceReference: undefined },
          { ...citation, sourceId: 'S2', sourceType: 'graph' },
        ]}
      />
    </MemoryRouter>,
  );
  expect(resolve).not.toHaveBeenCalled();
  expect(screen.queryByRole('img')).toBeNull();
});
it('never obtains a ticket after source validation fails', async () => {
  vi.spyOn(documentsApi, 'resolveSource').mockRejectedValue(
    new Error('revoked'),
  );
  const access = vi.spyOn(documentsApi, 'resourceAccess');
  render(
    <MemoryRouter>
      <AnswerSourceImages citations={[citation]} />
    </MemoryRouter>,
  );
  await screen.findByText('[S1] 图片来源暂不可用，请重新打开引用核对。');
  expect(access).not.toHaveBeenCalled();
});
it('cancels abandoned lookups and never displays their late image result', async () => {
  let release!: (value: any) => void;
  const resolve = vi
    .spyOn(documentsApi, 'resolveSource')
    .mockImplementation(() => new Promise((r) => (release = r)));
  const access = vi.spyOn(documentsApi, 'resourceAccess');
  const view = render(
    <MemoryRouter>
      <AnswerSourceImages citations={[citation]} />
    </MemoryRouter>,
  );
  view.rerender(
    <MemoryRouter>
      <AnswerSourceImages citations={[]} />
    </MemoryRouter>,
  );
  expect(resolve.mock.calls[0][2]?.aborted).toBe(true);
  release({ ...base, images: [image] });
  await waitFor(() => expect(access).not.toHaveBeenCalled());
  expect(screen.queryByRole('img')).toBeNull();
});
