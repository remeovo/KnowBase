const currencyEscape = /(?<!\\)\\(?=\$[0-9])/g;
const columnGap = /(?<=\S) {2,}(?=\S)/g;

export function unescapeMarkdownCurrency(text: string): string {
  return text.replace(currencyEscape, '');
}

function restoreColumnGaps(content: string, quote: string): string | undefined {
  const offsets: { end: number; removed: number }[] = [];
  let removed = 0;
  const normalized = content.replace(columnGap, (gap, index: number) => {
    const end = index - removed + 2;
    removed += gap.length - 2;
    offsets.push({ end, removed });
    return '  ';
  });
  const target = quote.replace(columnGap, '  ');
  const start = normalized.indexOf(target);
  if (start < 0 || normalized.indexOf(target, start + 1) >= 0) return;
  const originalOffset = (position: number) =>
    position + (offsets.findLast((gap) => gap.end <= position)?.removed ?? 0);
  return content.slice(
    originalOffset(start),
    originalOffset(start + target.length),
  );
}

export function resolveAnswerQuote(
  content: string | undefined,
  quote: string,
): string | undefined {
  if (!content || !quote) return;
  if (content.includes(quote)) return quote;
  if (/ {2}/.test(content) && / {2}/.test(quote)) {
    const restored = restoreColumnGaps(content, quote);
    if (restored) return restored;
  }
  if (!/\$[0-9]/.test(quote)) return;

  // Search the rendered currency spelling, then return the exact indexed span.
  const offsets = [...content.matchAll(currencyEscape)].map(
    ({ index }, removed) => index - removed,
  );
  if (!offsets.length) return;
  const start = unescapeMarkdownCurrency(content).indexOf(quote);
  if (start < 0) return;
  const end = start + quote.length;
  const rawStart = start + offsets.filter((offset) => offset < start).length;
  const rawEnd = end + offsets.filter((offset) => offset < end).length;
  return content.slice(rawStart, rawEnd);
}
