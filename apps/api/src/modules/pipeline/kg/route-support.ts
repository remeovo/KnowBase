import { markdownBlocks } from '../../ingestion/markdown-blocks';

export const normalizeRouteSupport = (text: string) =>
  text.replace(/\s+/gu, ' ').trim();

export function routeSupportProse(content: string): string[] {
  const blocks = markdownBlocks(content);
  if (
    blocks.some(
      ({ kind, text }) =>
        kind !== 'code' && /<!--|-->|^[ \t]*<[!?/A-Za-z]/mu.test(text),
    )
  )
    return [];
  return blocks
    .filter(
      ({ kind, text }) =>
        (kind === 'paragraph' || kind === 'list') &&
        !/^\s*(?:Route(?:-Support)?:|>|<)/mu.test(text) &&
        !/<!--|-->|^ {4}|^\t/u.test(text),
    )
    .map(({ text }) => normalizeRouteSupport(text));
}

export function hasUniqueRouteSupport(prose: string[], quote: string): boolean {
  if (!quote) return false;
  let count = 0;
  for (const block of prose) {
    const first = block.indexOf(quote);
    if (first < 0) continue;
    if (++count > 1 || block.indexOf(quote, first + 1) >= 0) return false;
  }
  return count === 1;
}
