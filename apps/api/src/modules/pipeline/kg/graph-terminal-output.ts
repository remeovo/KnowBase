import type { DocumentBlock } from '../../ingestion/document-structure';

export function splitTerminalOutput(
  source: string,
  blocks: DocumentBlock[],
): [string, string] | null {
  const block = blocks.at(-1);
  if (
    block?.kind !== 'code' ||
    blocks.slice(0, -1).some(({ kind }) => kind !== 'heading') ||
    source.slice(block.end).trim()
  )
    return null;

  const [opening, separator, ...lines] = block.text.split(/(?<=\n)/u);
  const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(opening.trimEnd());
  const closing = lines.pop();
  if (!fence || closing?.trim() !== fence[1] || lines.length < 4) return null;

  const columns = separator?.trim().split(/[ \t]{2,}/u);
  if (
    !columns ||
    columns.length < 3 ||
    columns.some((column) => !/^-{2,}$/u.test(column)) ||
    lines.some(
      (line) => line.trim().split(/[ \t]{2,}/u).length < columns.length,
    )
  )
    return null;

  const total = lines.reduce((sum, line) => sum + line.length, 0);
  const minimum = Math.max(80, Math.ceil(total / 4));
  let offset = lines[0].length;
  let bestDistance = Infinity;
  let cut = 0;
  for (let index = 2; index <= lines.length - 2; index++) {
    offset += lines[index - 1].length;
    const distance = Math.abs(total / 2 - offset);
    if (
      offset >= minimum &&
      total - offset >= minimum &&
      distance < bestDistance
    ) {
      bestDistance = distance;
      cut = index;
    }
  }
  if (!cut) return null;

  const header = source.slice(0, block.start) + opening + separator;
  const footer = closing + source.slice(block.end);
  return [
    header + lines.slice(0, cut).join('') + footer,
    header + lines.slice(cut).join('') + footer,
  ];
}
