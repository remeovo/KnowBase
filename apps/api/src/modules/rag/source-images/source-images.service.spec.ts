import { describe, expect, it, vi } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { SourceImagesService } from './source-images.service';
import { sourceImageScope } from './source-image-selection';
vi.mock('../../documents/entities/document.entity', () => ({
  Document: class {},
}));
const image = {
  type: 'image',
  url: '/storage?key=image',
  objectKey: 'assets/doc/image',
  contentType: 'image/png',
};
const document = {
  id: 'doc',
  contentId: 'body',
  version: 2,
  mimeType: 'application/pdf',
  storageKey: 'original/doc/file',
} as any;
const unit = {
  id: 'image-1',
  source: { page: 3 },
  data: {},
  text: '图一',
  objectKeys: [image.objectKey],
};
function fixture() {
  const content = {
    findByContentId: vi.fn().mockResolvedValue({
      documentId: 'doc',
      version: 2,
      assets: [image],
    }),
  };
  const evidence = { sourceImages: vi.fn().mockResolvedValue([unit]) };
  return {
    content,
    evidence,
    service: new SourceImagesService(content as any, evidence as any),
  };
}
describe('image provenance selection', () => {
  it('uses exact embedded URLs and validated spans, never a shared page', () => {
    expect(
      sourceImageScope(
        `![图](${image.url})`,
        [
          { start: 0, end: 30, source: { page: 3 } },
          { start: 5, end: 2 },
        ],
        [image as any],
      ),
    ).toEqual({
      objectKeys: [image.objectKey],
      spans: [{ start: 0, end: 30 }],
    });
    expect(sourceImageScope(`文本 ${image.url}`, [], [image as any])).toEqual({
      objectKeys: [],
      spans: [],
    });
    expect(
      sourceImageScope(`![图](${image.url}-foreign)`, [], [image as any])
        .objectKeys,
    ).toEqual([]);
  });
  it('links a visual-description chunk back to its original parser block without using page alone', () => {
    expect(
      sourceImageScope(
        '图像描述',
        [
          {
            start: 100,
            end: 140,
            source: { page: 2, partition: 2, blockIndex: 0 },
          },
        ],
        [],
      ).blocks,
    ).toEqual([{ blockIndex: 0, page: 2, partition: 2 }]);
    expect(
      sourceImageScope('x', [{ start: 1, end: 2, source: { page: 2 } }], [])
        .blocks,
    ).toBeUndefined();
  });
  it('binds images to adopted body assets and keeps text separate from visual descriptions', async () => {
    const f = fixture();
    f.evidence.sourceImages.mockResolvedValue([
      unit,
      {
        ...unit,
        id: 'description',
        data: { representation: 'visual_description' },
      },
      { ...unit, id: 'foreign', objectKeys: ['private/foreign'] },
    ]);
    expect(
      await f.service.select(document, {
        content: 'caption',
        ranges: [{ start: 0, end: 20 }],
      }),
    ).toEqual([
      {
        evidenceId: 'image-1',
        objectKey: image.objectKey,
        mimeType: 'image/png',
        caption: '图一',
        page: 3,
        representation: 'original_image',
      },
    ]);
    expect(f.evidence.sourceImages).toHaveBeenCalledWith('doc', 'body', {
      objectKeys: [],
      spans: [{ start: 0, end: 20 }],
    });
  });
  it.each([undefined, { documentId: 'doc', assets: [] }])(
    'preserves access to the text citation when no image assets are available',
    async (body) => {
      const f = fixture();
      f.content.findByContentId.mockResolvedValue(body as any);
      await expect(
        f.service.select(document, { content: 'x', ranges: [] }),
      ).resolves.toEqual([]);
      expect(f.evidence.sourceImages).not.toHaveBeenCalled();
    },
  );
  it('rejects a body belonging to another document', async () => {
    const f = fixture();
    f.content.findByContentId.mockResolvedValue({ documentId: 'other' } as any);
    await expect(
      f.service.select(document, { content: 'x', ranges: [] }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(f.evidence.sourceImages).not.toHaveBeenCalled();
  });
  it('accepts the same immutable body after a metadata-only version increase', async () => {
    const f = fixture();
    f.content.findByContentId.mockResolvedValue({
      documentId: 'doc',
      version: 1,
      assets: [image],
    });
    expect(
      await f.service.select(document, { content: 'x', ranges: [] }),
    ).toHaveLength(1);
  });
  it('ignores unsafe image formats, caps images and deduplicates reused assets', async () => {
    const f = fixture();
    const assets = Array.from({ length: 8 }, (_, i) => ({
      ...image,
      objectKey: `assets/doc/${i}`,
    }));
    f.content.findByContentId.mockResolvedValue({
      documentId: 'doc',
      version: 2,
      assets: [
        ...assets,
        { ...image, objectKey: 'svg', contentType: 'image/svg+xml' },
      ],
    } as any);
    f.evidence.sourceImages.mockResolvedValue([
      { ...unit, objectKeys: ['svg', assets[0].objectKey] },
      ...assets.map((a) => ({ ...unit, objectKeys: [a.objectKey] })),
    ]);
    const images = await f.service.select(document, {
      content: 'x',
      ranges: [],
    });
    expect(images.map((item) => item.objectKey)).toEqual(
      assets.slice(0, 6).map((asset) => asset.objectKey),
    );
  });
  it('returns the actual original for image uploads without substituting extracted crops', async () => {
    const f = fixture();
    expect(
      await f.service.select(
        { ...document, mimeType: 'image/jpeg' },
        { content: 'ocr', ranges: [] },
      ),
    ).toMatchObject([
      {
        objectKey: document.storageKey,
        mimeType: 'image/jpeg',
        evidenceId: 'original-file',
      },
    ]);
    expect(f.content.findByContentId).not.toHaveBeenCalled();
  });
});
