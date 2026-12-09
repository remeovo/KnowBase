import { createHash } from 'node:crypto';
import type { EvidenceUnit } from '../../documents/evidence/evidence.types';
import type { StructuredChunk } from './chunk.types';

interface Cell {
  address: string;
  text: string;
  coveredBy?: unknown;
  formula?: unknown;
  hasCachedResult?: unknown;
  value?: unknown;
}

const address = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
const oneLine = (value: string) => value.replace(/\s+/gu, ' ').trim();

function rowCells(unit: EvidenceUnit) {
  const row = unit.source.rowStart;
  if (
    unit.kind !== 'worksheet_row' ||
    unit.data.sheetState !== 'visible' ||
    !Number.isSafeInteger(row) ||
    row! < 1 ||
    unit.source.rowEnd !== row ||
    !unit.source.sheet ||
    !Array.isArray(unit.data.cells)
  )
    return [];
  return unit.data.cells.filter(
    (cell): cell is Cell =>
      cell &&
      typeof cell.address === 'string' &&
      address.test(cell.address) &&
      Number(cell.address.match(/\d+$/)![0]) === row &&
      typeof cell.text === 'string',
  );
}

function cellLine(cell: Cell, lead: string, budget: number) {
  if (typeof cell.coveredBy === 'string' && address.test(cell.coveredBy))
    return lead + '合并至 ' + cell.coveredBy;
  if (typeof cell.formula === 'string' && cell.formula.length) {
    const cached =
      cell.hasCachedResult === true
        ? '，缓存结果为 ' + oneLine(cell.text)
        : cell.hasCachedResult === false
          ? '，无缓存结果（未保存计算结果）'
          : '';
    const formula = '公式 =' + oneLine(cell.formula);
    return (
      lead +
      (formula.length + cached.length <= budget
        ? formula
        : '公式（节选略）') +
      cached
    );
  }
  const value =
    oneLine(cell.text) ||
    (cell.value == null || cell.value === '' ? '空白' : '无显示文本');
  if (value.length <= budget) return lead + value;
  const excerpt = value
    .slice(0, budget - 1)
    .replace(/[\uD800-\uDBFF]$/u, '');
  return lead + excerpt + '…';
}

export function worksheetChunks(
  units: EvidenceUnit[],
  size: number,
): StructuredChunk[] {
  const firstRows = new Map<string, string>();
  for (const unit of units) {
    if (unit.source.rowStart !== 1) continue;
    const firstRow = rowCells(unit)
      .filter(
        (cell) => !cell.formula && !cell.coveredBy && oneLine(cell.text),
      )
      .map((cell) => cell.address + ' ' + oneLine(cell.text))
      .join('，');
    if (firstRow && firstRow.length < size / 4)
      firstRows.set(
        unit.source.sheet!,
        '工作表第 1 行：' + firstRow + '\n',
      );
  }

  const chunks: StructuredChunk[] = [];
  for (const unit of units) {
    const cells = rowCells(unit);
    if (!cells.length) continue;
    const sheet = unit.source.sheet!;
    const title = '工作表：' + oneLine(sheet) + '\n';
    const context =
      unit.source.rowStart === 1 ? '' : (firstRows.get(sheet) ?? '');
    const prefix = title + context;
    let content = prefix;
    let first: string | undefined;
    let last: string;
    const flush = () => {
      if (!first) return;
      chunks.push({
        content,
        embeddingText: content,
        headingPath: [],
        ranges: [],
        contentHash: createHash('sha256').update(content).digest('hex'),
        strategy: 'worksheet-rows-v1',
        worksheet: {
          sheet,
          cellRange: first === last ? first : first + ':' + last,
        },
      });
      content = prefix;
      first = undefined;
    };
    for (const cell of cells) {
      const lead = oneLine(sheet) + '!' + cell.address + ' ';
      const budget = size - prefix.length - lead.length;
      if (budget < 4) continue;
      const line = cellLine(cell, lead, budget);
      if (prefix.length + line.length > size) continue;
      if (content.length + (first ? 1 : 0) + line.length > size) flush();
      if (first) content += '\n';
      content += line;
      first ??= cell.address;
      last = cell.address;
    }
    flush();
  }
  return chunks;
}
