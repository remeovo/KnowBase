import type { EvidenceUnit } from './evidence.types';

export interface ImageScope {
  objectKeys: string[];
  spans: Array<{ start: number; end: number }>;
  blocks?: Array<Record<string, string | number>>;
}

export function imageSpanFilters(spans: ImageScope['spans']) {
  return spans.map(({ start, end }) => ({
    'data.markdownStart': { $lt: end, $gte: 0 },
    'data.markdownEnd': { $gt: start },
  }));
}

export function linkedImageKeys(
  descriptions: Array<Partial<Pick<EvidenceUnit, 'data' | 'objectKeys'>>>,
) {
  const links = new Map<string, Set<string>>();
  for (const { data, objectKeys } of descriptions) {
    const id = data?.inputEvidenceId;
    if (typeof id !== 'string' || !id.trim() || !Array.isArray(objectKeys))
      continue;
    const keys = links.get(id) ?? new Set<string>();
    for (const key of objectKeys)
      if (typeof key === 'string' && key.length) keys.add(key);
    if (keys.size) links.set(id, keys);
  }
  return links;
}
