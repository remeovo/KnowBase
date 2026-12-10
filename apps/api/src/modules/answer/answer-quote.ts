const currencyEscape = /(?<!\\)\\(?=\$[0-9])/g;

export function unescapeMarkdownCurrency(text: string): string {
  return text.replace(currencyEscape, '');
}

export function resolveAnswerQuote(
  content: string | undefined,
  quote: string,
): string | undefined {
  if (!content || !quote) return;
  if (content.includes(quote)) return quote;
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
