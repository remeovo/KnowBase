import { markdownBlocks } from '../../ingestion/markdown-blocks';
import { normalizeRouteSupport } from './route-support';

const stableId = String.raw`[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}`;
export const ROUTE_STABLE_ID = new RegExp(`^${stableId}$`, 'u');
export const DECLARED_ROUTE_KINDS = ['forwards-to', 'archives-to'] as const;
export type DeclaredRouteKind = (typeof DECLARED_ROUTE_KINDS)[number];

const endpoint = String.raw`(${stableId})\|([A-Za-z][A-Za-z0-9_.-]{0,63})`;
const declaration = new RegExp(
  String.raw`^Route: \[${endpoint}\] -(forwards-to|archives-to|links-to)-> \[${endpoint}\]$`,
);

export function declaredEndpointLabel(
  quote: string,
  id: string,
  role: 'from' | 'to',
) {
  const match = declaration.exec(quote);
  if (!match) return null;
  const [, fromId, fromLabel, kind, toId, toLabel] = match;
  if (kind !== 'forwards-to' && kind !== 'archives-to') return null;
  return role === 'from'
    ? fromId === id
      ? fromLabel
      : null
    : toId === id
      ? toLabel
      : null;
}

export interface RouteFact {
  fromId: string;
  fromAlias: string;
  toId: string;
  toAlias: string;
  kind: string;
  quote: string;
  supportQuote?: string;
}

export function routeFacts(content: string): RouteFact[] {
  if (!/^Route: /mu.test(content)) return [];
  const blocks = markdownBlocks(content);
  if (
    blocks.some(
      (block) =>
        block.kind !== 'code' &&
        /<!--|-->|^[ \t]*<[!?/A-Za-z]/mu.test(block.text),
    )
  )
    return [];
  const facts = new Map<string, RouteFact>();
  const ambiguous = new Set<string>();
  for (const block of blocks) {
    if (block.kind !== 'paragraph') continue;
    const lines = block.text.split('\n').map((line) => line.trimEnd());
    const marker =
      lines.length === 2 && /^Route-Support: (.{12,320})$/u.exec(lines[1]);
    const supportQuote = marker ? normalizeRouteSupport(marker[1]) : undefined;
    if (
      marker &&
      (!supportQuote ||
        supportQuote.length < 12 ||
        /Route(?:-Support)?:/u.test(supportQuote))
    )
      continue;
    const declarations = (marker ? lines.slice(0, 1) : lines).map((line) =>
      declaration.exec(line),
    );
    if (!declarations.every((match) => match !== null)) continue;
    for (const [
      quote,
      fromId,
      fromAlias,
      kind,
      toId,
      toAlias,
    ] of declarations) {
      if (fromId === toId || fromId.split('.')[0] !== toId.split('.')[0])
        continue;
      if (ambiguous.has(quote)) continue;
      const previous = facts.get(quote);
      if (previous && previous.supportQuote !== supportQuote) {
        facts.delete(quote);
        ambiguous.add(quote);
        continue;
      }
      facts.set(quote, {
        fromId,
        toId,
        fromAlias: fromAlias.toLowerCase(),
        toAlias: toAlias.toLowerCase(),
        kind,
        quote,
        ...(supportQuote && { supportQuote }),
      });
    }
  }
  return [...facts.values()].slice(0, 32);
}
