import { markdownBlocks } from '../../ingestion/markdown-blocks';

export const GRAPH_PROSE_INPUT_POLICY = 'exclude-fenced-code-v1';

export function graphProseInput(source: string): string {
  const fences = markdownBlocks(source).filter(
    (block) => block.kind === 'code',
  );
  if (!fences.length) return source;
  let offset = 0;
  const parts = [];
  for (const fence of fences) {
    parts.push(source.slice(offset, fence.start));
    offset = fence.end;
  }
  parts.push(source.slice(offset));
  const prose = parts.join('\n\n');
  return markdownBlocks(prose).some((block) => block.kind !== 'heading')
    ? prose.trim()
    : '';
}
