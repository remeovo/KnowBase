import { markdownBlocks } from '../../ingestion/markdown-blocks';
import {
  GraphExtractionOutputLimitError,
  RawGraphExtraction,
} from './graph-extractor.types';
import { splitTerminalOutput } from './graph-terminal-output';

export const GRAPH_OVERFLOW_POLICY = 'split-markdown-once-v3';

function splitSource(source: string): [string, string] | null {
  const minimum = Math.max(80, Math.ceil(source.length / 4));
  const middle = source.length / 2;
  const blocks = markdownBlocks(source);
  const valid = (offset: number) =>
    offset >= minimum && offset <= source.length - minimum;
  const nearest = (offsets: number[]) =>
    offsets
      .filter(valid)
      .sort(
        (left, right) => Math.abs(middle - left) - Math.abs(middle - right),
      )[0];
  const betweenBlocks = nearest(
    blocks.flatMap((block, index) =>
      index && blocks[index - 1].kind !== 'heading' ? [block.start] : [],
    ),
  );
  const withinProse = () =>
    nearest(
      blocks.flatMap((block) => {
        if (block.kind !== 'paragraph') return [];
        return [
          ...block.text.matchAll(
            /(`+)[^\n]*?\1(?!`)|[。！？；]|[.!?](?:[ \t]+|(?=\r?$))/gmu,
          ),
        ]
          .filter((match) => !match[0].startsWith('`'))
          .map((match) => block.start + match.index + match[0].length);
      }),
    );
  const betweenListItems = () =>
    nearest(
      blocks.flatMap((block) => {
        if (block.kind !== 'list' || /<!--|-->/u.test(block.text)) return [];
        return [...block.text.matchAll(/^(?:[-+*]|\d{1,9}[.)])[ \t]+\S/gmu)]
          .filter((match) => match.index > 0)
          .map((match) => block.start + match.index);
      }),
    );
  const cut = betweenBlocks ?? withinProse() ?? betweenListItems();
  return cut === undefined
    ? splitTerminalOutput(source, blocks)
    : [source.slice(0, cut), source.slice(cut)];
}

export async function recoverGraphOverflow(
  source: string,
  extract: (text: string) => Promise<RawGraphExtraction>,
): Promise<RawGraphExtraction> {
  try {
    return await extract(source);
  } catch (error) {
    if (!(error instanceof GraphExtractionOutputLimitError)) throw error;
    const parts = splitSource(source);
    if (!parts) throw error;
    const first = await extract(parts[0]);
    const second = await extract(parts[1]);
    return {
      entities: [...first.entities, ...second.entities],
      relations: [...first.relations, ...second.relations],
    };
  }
}
