import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../documents/entities/document.entity', () => ({
  Document: class {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED' },
}));
import { SourceQueryService } from './source-query.service';

const user = { id: 'reader', role: 'MEMBER' as const };
const reference = {
  version: 2,
  contentId: 'body',
  generation: 'gen',
  chunkIndex: 0,
};
const document = {
  title: 'Report',
  version: 2,
  contentId: 'body',
  status: 'PUBLISHED',
  storageKey: 'original/fixture.pdf',
  mimeType: 'application/pdf',
};

function fixture() {
  const documents = {
    findAuthorizedEntity: vi.fn().mockResolvedValue(document),
  };
  const generations = { active: vi.fn().mockResolvedValue(['gen']) };
  const index = {
    sourceEvidence: vi.fn().mockResolvedValue({
      ranges: [
        { start: 0, end: 10, source: { page: 2 } },
        { start: 11, end: 30, source: { page: 2 } },
      ],
      content: 'Indexed evidence',
    }),
  };
  const sourceImages = { select: vi.fn().mockResolvedValue([]) };
  return {
    service: new SourceQueryService(
      documents as any,
      generations as any,
      index as any,
      sourceImages as any,
    ),
    documents,
    generations,
    index,
    sourceImages,
  };
}

describe('SourceQueryService', () => {
  it('opens a page from the exact active chunk and returns the original object', async () => {
    const { service, index, generations } = fixture();
    await expect(service.resolve('doc', reference, user)).resolves.toEqual({
      title: 'Report',
      version: 2,
      mimeType: document.mimeType,
      storageKey: document.storageKey,
      location: { kind: 'pdf', page: 2 },
      excerpt: 'Indexed evidence',
    });
    expect(index.sourceEvidence).toHaveBeenCalledWith('doc', 2, 'gen', 0);
    expect(generations.active).toHaveBeenCalledTimes(2);
    expect(generations.active).toHaveBeenCalledWith(
      'rag',
      ['doc'],
      [{ documentId: 'doc', version: 2 }],
    );
  });

  it('returns images for the exact active chunk', async () => {
    const { service, sourceImages } = fixture();
    const image = { objectKey: 'assets/doc/cited.png' };
    sourceImages.select.mockResolvedValue([image]);
    await expect(
      service.resolve('doc', reference, user),
    ).resolves.toMatchObject({
      images: [image],
    });
    expect(sourceImages.select).toHaveBeenCalledWith(
      document,
      expect.objectContaining({ content: 'Indexed evidence' }),
    );
  });

  it('offers the original for version-only references without looking up a chunk', async () => {
    const { service, index } = fixture();
    await expect(
      service.resolve('doc', { version: 2 }, user),
    ).resolves.toMatchObject({
      location: { kind: 'original' },
    });
    expect(index.sourceEvidence).not.toHaveBeenCalled();
  });

  it('rejects incomplete or outdated revisions before reading the index', async () => {
    const { service, index } = fixture();
    await expect(
      service.resolve('doc', { version: 2, generation: 'gen' }, user),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.resolve('doc', { ...reference, contentId: 'older-body' }, user),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(index.sourceEvidence).not.toHaveBeenCalled();
  });

  it('rejects generations replaced before or during lookup', async () => {
    const { service, generations, index } = fixture();
    generations.active.mockResolvedValueOnce(['replacement']);
    await expect(
      service.resolve('doc', reference, user),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(index.sourceEvidence).not.toHaveBeenCalled();
    generations.active
      .mockResolvedValueOnce(['gen'])
      .mockResolvedValueOnce(['replacement']);
    await expect(
      service.resolve('doc', reference, user),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('fails closed when access is revoked during lookup or the document is deleted', async () => {
    const { service, documents, index, sourceImages } = fixture();
    sourceImages.select.mockResolvedValue([
      { objectKey: 'assets/doc/cited.png' },
    ]);
    documents.findAuthorizedEntity
      .mockResolvedValueOnce(document)
      .mockRejectedValueOnce(new ForbiddenException());
    await expect(
      service.resolve('doc', reference, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    documents.findAuthorizedEntity.mockRejectedValueOnce(
      new NotFoundException(),
    );
    await expect(
      service.resolve('doc', reference, user),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(index.sourceEvidence).toHaveBeenCalledTimes(1);
    expect(sourceImages.select).toHaveBeenCalledTimes(1);
  });
});
