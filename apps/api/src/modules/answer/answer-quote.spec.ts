import { describe, expect, it } from 'vitest';
import { resolveAnswerQuote } from './answer-quote';

const indexed = String.raw`前文 \$5。收入超过 \$120,000 或低于 $300 时，参见 Pub. 505。后文 \$50。`;

describe('indexed answer quotation', () => {
  it('restores an omitted currency escape and returns the original continuous span', () => {
    expect(
      resolveAnswerQuote(
        indexed,
        '收入超过 $120,000 或低于 $300 时，参见 Pub. 505。',
      ),
    ).toBe(String.raw`收入超过 \$120,000 或低于 $300 时，参见 Pub. 505。`);
  });
  it('maps multiple escapes inside a quote to the original span', () => {
    expect(
      resolveAnswerQuote(String.raw`甲 \$6，乙 \$8。`, '甲 $6，乙 $8。'),
    ).toBe(String.raw`甲 \$6，乙 \$8。`);
  });
  it('prefers a verbatim hit when an escaped alternative also exists', () => {
    expect(
      resolveAnswerQuote(String.raw`应付 \$6。应付 $6。`, '应付 $6。'),
    ).toBe('应付 $6。');
  });
  it.each([
    '收入超过 $12,000 或低于 $300 时，参见 Pub. 505。',
    '收入超过 $120,000 时，参见 Pub. 505。',
    '收入超过 $120,000 或低于 $300 时，参见 Pub. 550。',
    '前文 $5。后文 $50。',
  ])('rejects modified or noncontiguous evidence %s', (quote) => {
    expect(resolveAnswerQuote(indexed, quote)).toBeUndefined();
  });
  it('keeps other punctuation and doubled backslashes literal', () => {
    expect(
      resolveAnswerQuote(String.raw`费用 \\$6。附录 \*标记。`, '费用 $6。'),
    ).toBeUndefined();
    expect(
      resolveAnswerQuote(
        String.raw`费用 \$6。附录 \*标记。`,
        '费用 $6。附录 *标记。',
      ),
    ).toBeUndefined();
    expect(
      resolveAnswerQuote('费用 $6。', String.raw`费用 \$6。`),
    ).toBeUndefined();
  });
});
