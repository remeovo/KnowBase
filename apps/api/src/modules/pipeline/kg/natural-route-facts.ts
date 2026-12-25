import { markdownBlocks } from '../../ingestion/markdown-blocks';

export const NATURAL_ROUTE_KINDS = ['stored-in', 'reused-by'] as const;

type Endpoint = 'markdown' | 'mongodb' | 'rag' | 'kg';

interface NaturalRouteFact {
  from: Endpoint;
  to: Endpoint;
  kind: (typeof NATURAL_ROUTE_KINDS)[number];
  quote: string;
}

const suppressed =
  /(?:不(?:再|会|能|支持|使用|保存|复用)|未(?:启用|采用|使用)|尚未|仅在|如果|假设|例如|示例|计划|候选|建议|未来|拟|旧版|历史|\b(?:not|never|examples?|would|could|planned|legacy|formerly|proposed)\b)/iu;
const storage = [
  /^mongodb\s*(?:正文)?\s*(?:保存|存储)(?:可读(?:的)?|完整(?:的)?)?\s*markdown(?=\s|[、，。,.]|$)/iu,
  /^markdown\s*正文\s*(?:独立)?(?:保存|存储|写入)(?:在|到)?\s*mongodb(?=\s|[、，。,.]|$)/iu,
  /^mongodb\s+collection\s+document_content\s+stores\s+(?:the\s+)?(?:complete\s+)?markdown\s+body\b/iu,
];
const reuse =
  /^(rag\s*(?:和|与|、|\/|and)\s*kg|kg\s*(?:和|与|、|\/|and)\s*rag|rag|kg)\s*(?:通过同一服务)?(?:共享|复用)\s*mongodb\s*ingestion_chunks\s*(?:中的|内的|里的)\s*(?:结构分块|有序(?:分块)?产物|分块产物)(?=\s|[、，。,.]|$)/iu;

export function naturalRouteFacts(content: string): NaturalRouteFact[] {
  if (/<!--|-->/u.test(content)) return [];
  const facts = new Map<string, NaturalRouteFact>();
  for (const block of markdownBlocks(content)) {
    if (block.kind !== 'paragraph' && block.kind !== 'list') continue;
    if (block.headingPath.some((title) => suppressed.test(title))) continue;
    for (const rawLine of content.slice(block.start, block.end).split('\n')) {
      if (/^\s{4}|^\s*\t/u.test(rawLine)) continue;
      const quote = rawLine.trim();
      if (!quote || quote.length > 800) continue;
      const prose = quote.replace(/^[-*+]\s+/u, '').replace(/[*`]/gu, '');
      const firstSentence = prose.split(/[。！？；!?;]/u, 1)[0];
      if (
        suppressed.test(firstSentence) ||
        /[:：]/u.test(firstSentence) ||
        /[?？]/u.test(prose)
      )
        continue;
      const results: Omit<NaturalRouteFact, 'quote'>[] = [];
      if (storage.some((pattern) => pattern.test(firstSentence)))
        results.push({ from: 'markdown', to: 'mongodb', kind: 'stored-in' });
      const matches = reuse.exec(firstSentence);
      if (matches) {
        for (const target of matches[1].toLowerCase().matchAll(/rag|kg/gu)) {
          const to = target[0] === 'rag' ? 'rag' : 'kg';
          results.push({ from: 'mongodb', to, kind: 'reused-by' });
        }
      }
      for (const fact of results) {
        facts.set(JSON.stringify([fact.from, fact.to, quote]), {
          ...fact,
          quote,
        });
        if (facts.size === 32) return [...facts.values()];
      }
    }
  }
  return [...facts.values()];
}
