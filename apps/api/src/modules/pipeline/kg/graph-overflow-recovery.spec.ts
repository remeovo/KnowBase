import { describe, expect, it, vi } from 'vitest';
import {
  GraphExtractionOutputLimitError,
  GraphExtractionTimeoutError,
} from './graph-extractor.types';
import { recoverGraphOverflow } from './graph-overflow-recovery';

const upstream = {
  entities: [{ name: 'Upstream', type: 'service' }],
  relations: [],
};
const downstream = {
  entities: [],
  relations: [{ source: 'Relay', target: 'Downstream', type: 'forwards' }],
};
const firstPart = `# Heading\n\n${'Upstream delegates to Relay. '.repeat(8).trim()}`;
const secondPart = 'Relay forwards work to Downstream. '.repeat(8).trim();
const original = `${firstPart}\n\n${secondPart}`;
const eventColumns = '----    ------    ----    ----      -------';
const eventRows = [
  '  Normal  Scheduled  42s  scheduler  Successfully placed the example task on a worker',
  '  Normal  Pulled     41s  runtime    The example image already exists on this worker',
  '  Normal  Created    41s  runtime    Created the example task',
  '  Normal  Started    40s  runtime    Started the example task',
  '  Normal  Stopped    32s  runtime    Stopped the example task after its deadline',
];

describe('recoverGraphOverflow', () => {
  it('retains successful original results without extra requests', async () => {
    const extract = vi.fn().mockResolvedValue(upstream);
    await expect(recoverGraphOverflow(original, extract)).resolves.toBe(
      upstream,
    );
    expect(extract.mock.calls).toEqual([[original]]);
  });

  it('combines two successful verbatim pieces after explicit overflow', async () => {
    const extract = vi
      .fn()
      .mockRejectedValueOnce(new GraphExtractionOutputLimitError())
      .mockResolvedValueOnce(upstream)
      .mockResolvedValueOnce(downstream);
    await expect(recoverGraphOverflow(original, extract)).resolves.toEqual({
      entities: upstream.entities,
      relations: downstream.relations,
    });
    expect(extract.mock.calls).toEqual([
      [original],
      [`${firstPart}\n\n`],
      [secondPart],
    ]);
  });

  it('can cut a dense paragraph at prose punctuation but not inside inline code', async () => {
    const inline = `\`${'入口。出口。'.repeat(34)}\``;
    const source = `${'第一段入口描述。'.repeat(18)}${inline}${'第二段出口描述。'.repeat(18)}`;
    const extract = vi
      .fn()
      .mockRejectedValueOnce(new GraphExtractionOutputLimitError())
      .mockResolvedValue(upstream);
    await recoverGraphOverflow(source, extract);
    const [[left], [right]] = extract.mock.calls.slice(1);
    expect(left + right).toBe(source);
    expect([left, right].some((part) => part.includes(inline))).toBe(true);
  });

  it.each([
    ['- ', '- '],
    ['1. ', '2. '],
  ])(
    'keeps list items, their continuation text and nested entries intact (%s)',
    async (firstMarker, secondMarker) => {
      const firstItem = `${firstMarker}${'Queue A handles incoming work. '.repeat(6)}\n  - Retry details remain with the first item.\n`;
      const secondItem = `${secondMarker}${'Queue B handles follow-up work. '.repeat(7)}\n  The second item continues here.`;
      const input = `# Job patterns\n\n${firstItem}${secondItem}`;
      const extract = vi
        .fn()
        .mockRejectedValueOnce(new GraphExtractionOutputLimitError())
        .mockResolvedValueOnce(upstream)
        .mockResolvedValueOnce(downstream);
      await expect(recoverGraphOverflow(input, extract)).resolves.toEqual({
        entities: upstream.entities,
        relations: downstream.relations,
      });
      expect(extract.mock.calls).toEqual([
        [input],
        [`# Job patterns\n\n${firstItem}`],
        [secondItem],
      ]);
    },
  );

  it('retries a columnar terminal log as two fenced sets of complete records', async () => {
    const wrap = (rows: string[]) =>
      ['# Troubleshooting', '', '```', eventColumns, ...rows, '```'].join(
        '\r\n',
      );
    const input = wrap(eventRows);
    const extract = vi
      .fn()
      .mockRejectedValueOnce(new GraphExtractionOutputLimitError())
      .mockResolvedValueOnce(upstream)
      .mockResolvedValueOnce(downstream);
    await expect(recoverGraphOverflow(input, extract)).resolves.toEqual({
      entities: upstream.entities,
      relations: downstream.relations,
    });
    expect(extract.mock.calls).toEqual([
      [input],
      [wrap(eventRows.slice(0, 2))],
      [wrap(eventRows.slice(2))],
    ]);
  });

  it.each([
    'small block',
    `\`\`\`\n${'one fenced line。\n'.repeat(40)}\`\`\``,
    ['```sh', eventColumns, ...eventRows, '```'].join('\n'),
    ['```', eventColumns, ...eventRows, 'continuation', '```'].join('\n'),
    ['```', eventColumns, ...eventRows].join('\n'),
    `| Key | Fact |\n| --- | --- |\n${'| Key | A long relationship。 |\n'.repeat(25)}`,
    `- One item\n${'  - Nested detail.\n'.repeat(25)}`,
    `- One item\n  <!--\n${'- Hidden line.\n'.repeat(25)}-->`,
  ])('does not force a split through an indivisible block', async (content) => {
    const error = new GraphExtractionOutputLimitError();
    const extract = vi.fn().mockRejectedValue(error);
    await expect(recoverGraphOverflow(content, extract)).rejects.toBe(error);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('cannot retry normal failures or publish a partial result from failed children', async () => {
    const timeout = new GraphExtractionTimeoutError(35000);
    const extract = vi.fn().mockRejectedValueOnce(timeout);
    await expect(recoverGraphOverflow(original, extract)).rejects.toBe(timeout);
    expect(extract).toHaveBeenCalledTimes(1);
    extract.mockClear();
    const limit = new GraphExtractionOutputLimitError();
    extract
      .mockRejectedValueOnce(limit)
      .mockResolvedValueOnce(upstream)
      .mockRejectedValueOnce(limit);
    await expect(recoverGraphOverflow(original, extract)).rejects.toBe(limit);
    expect(extract).toHaveBeenCalledTimes(3);
  });
});
