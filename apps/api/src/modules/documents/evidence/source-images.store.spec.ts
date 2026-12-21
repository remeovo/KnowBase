import { expect, it, vi } from 'vitest';
import { DocumentEvidenceStore } from './document-evidence.store';

function query(rows: unknown[] = []) {
  const chain = {
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockReturnThis(),
    exec: vi.fn().mockResolvedValue(rows),
  };
  return chain;
}

it('queries only the exact document and body and overlaps half-open source spans, with bounded image results', async () => {
  const chain = query();
  const model = { find: vi.fn().mockReturnValue(chain) };
  const store = new DocumentEvidenceStore(model as any);
  expect(
    await store.sourceImages('doc', 'body', { objectKeys: [], spans: [] }),
  ).toEqual([]);
  expect(model.find).not.toHaveBeenCalled();
  await store.sourceImages('doc', 'body', {
    objectKeys: ['assets/doc/image'],
    spans: [{ start: 20, end: 40 }],
  });
  expect(model.find).toHaveBeenCalledWith({
    documentId: 'doc',
    contentId: 'body',
    kind: 'image',
    'data.representation': { $ne: 'visual_description' },
    $or: [
      { objectKeys: { $in: ['assets/doc/image'] } },
      {
        'data.markdownStart': { $lt: 40, $gte: 0 },
        'data.markdownEnd': { $gt: 20 },
      },
    ],
  });
  expect(chain.limit).toHaveBeenCalledWith(24);
});

it('follows overlapping visual descriptions to the exact original and returns only shared object keys', async () => {
  const original = {
    id: 'crop',
    data: { representation: 'image_crop' },
    objectKeys: ['assets/doc/crop.png', 'assets/doc/unrelated.png'],
  };
  const describe = query([
    {
      data: { inputEvidenceId: 'crop' },
      objectKeys: ['assets/doc/crop.png'],
    },
  ]);
  const originals = query([original]);
  const directImage = {
    ...original,
    id: 'direct',
    objectKeys: ['direct.png'],
  };
  const model = {
    find: vi.fn((filter: Record<string, unknown>) => {
      if (filter['data.representation'] === 'visual_description')
        return describe;
      if (
        Array.isArray(filter.$or) &&
        filter.$or.some(({ id }) => id === 'crop')
      )
        return originals;
      return query([directImage, original]);
    }),
  };
  const store = new DocumentEvidenceStore(model as any);

  expect(
    await store.sourceImages('doc', 'body', {
      objectKeys: [],
      spans: [{ start: 40, end: 60 }],
    }),
  ).toEqual([
    { ...original, objectKeys: ['assets/doc/crop.png'] },
    directImage,
  ]);
  expect(model.find).toHaveBeenCalledWith({
    documentId: 'doc',
    contentId: 'body',
    kind: 'image',
    'data.representation': 'visual_description',
    $or: [
      {
        'data.markdownStart': { $lt: 60, $gte: 0 },
        'data.markdownEnd': { $gt: 40 },
      },
    ],
  });
  expect(model.find).toHaveBeenCalledWith({
    documentId: 'doc',
    contentId: 'body',
    kind: 'image',
    'data.representation': { $ne: 'visual_description' },
    $or: [{ id: 'crop', objectKeys: { $in: ['assets/doc/crop.png'] } }],
  });
});

it('does not follow malformed or empty image links', async () => {
  const descriptions = query([
    { data: { inputEvidenceId: { $ne: '' } }, objectKeys: ['image.png'] },
    { data: { inputEvidenceId: '' }, objectKeys: ['image.png'] },
    { data: { inputEvidenceId: 'image' }, objectKeys: [] },
    { objectKeys: ['image.png'] },
  ]);
  const model = {
    find: vi.fn((filter: Record<string, unknown>) =>
      filter['data.representation'] === 'visual_description'
        ? descriptions
        : query(),
    ),
  };
  const store = new DocumentEvidenceStore(model as any);
  expect(
    await store.sourceImages('doc', 'body', {
      objectKeys: [],
      spans: [{ start: 40, end: 60 }],
    }),
  ).toEqual([]);
  expect(model.find).toHaveBeenCalledTimes(2);
});
