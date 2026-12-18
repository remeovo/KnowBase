import { expect, it, vi } from 'vitest';
import { DocumentEvidenceStore } from './document-evidence.store';
it('queries only the exact document and body and overlaps half-open source spans, with bounded original image results', async () => {
  const chain = {
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockReturnThis(),
    exec: vi.fn().mockResolvedValue([]),
  };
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
