import type { ChunkRange } from '../../pipeline/chunk/chunk.types';

export interface ImageScope {
  objectKeys: string[];
  spans: Array<{ start: number; end: number }>;
  blocks?: Array<Record<string, string | number>>;
}

// Only an embedded image URL, an exact parser block identity, or overlapping span proves a
// connection. A shared physical page alone does not make an image relevant.
export function sourceImageScope(
  content: string,
  ranges: ChunkRange[],
  assets: Array<{ type: string; url?: string; objectKey: string }>,
): ImageScope {
  const urls = new Set(
    [...content.matchAll(/!\[[^\]]*\]\(([^\s)]+)\)/g)].map((x) => x[1]),
  );
  const blocks = ranges.flatMap(({ source }) => {
    if (!Number.isSafeInteger(source?.blockIndex) || source!.blockIndex! < 0)
      return [];
    const identity: Record<string, string | number> = {
      blockIndex: source!.blockIndex!,
    };
    for (const field of ['page', 'partition', 'slide', 'sheet'] as const) {
      const value = source?.[field];
      if (
        (typeof value === 'number' &&
          Number.isSafeInteger(value) &&
          value > 0) ||
        (typeof value === 'string' && value.trim())
      )
        identity[field] = value;
    }
    return Object.keys(identity).length > 1 ? [identity] : [];
  });
  return {
    ...(blocks.length ? { blocks } : {}),
    objectKeys: assets
      .filter(
        (asset) =>
          asset.type === 'image' &&
          typeof asset.url === 'string' &&
          urls.has(asset.url),
      )
      .map((asset) => asset.objectKey),
    spans: ranges
      .filter(
        ({ start, end }) =>
          Number.isSafeInteger(start) &&
          start >= 0 &&
          Number.isSafeInteger(end) &&
          end > start,
      )
      .map(({ start, end }) => ({ start, end })),
  };
}

export const DISPLAY_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
