import type {
  ChunkRange,
  WorksheetChunkSource,
} from '../pipeline/chunk/chunk.types';
import { isWebAnchor } from '../ingestion/web-anchor';

export type SourceLocation =
  | { kind: 'pdf'; page: number; continuationPages?: number[] }
  | { kind: 'slide'; slide: number }
  | { kind: 'sheet'; sheet: string; cellRange?: string }
  | { kind: 'web-snapshot'; anchor: string }
  | { kind: 'original' };

export function locateSource(
  mimeType: string,
  ranges: ChunkRange[],
  worksheet?: WorksheetChunkSource,
): SourceLocation {
  const mime = mimeType.toLowerCase();
  const anchor = ranges[0]?.source?.webAnchor;
  if (
    mime === 'application/json' &&
    isWebAnchor(anchor) &&
    ranges.every((range) => range.source?.webAnchor === anchor)
  )
    return { kind: 'web-snapshot', anchor };
  if (mime === 'application/pdf') {
    const page = ranges[0]?.source?.page;
    if (
      typeof page === 'number' &&
      Number.isSafeInteger(page) &&
      page > 0 &&
      ranges.every((range) => range.source?.page === page)
    ) {
      const continuationPages = [
        ...new Set(
          ranges.flatMap(({ source }) => {
            const extra = source?.tableContinuation?.page;
            return extra === page + 1 ? [extra] : [];
          }),
        ),
      ];
      return {
        kind: 'pdf',
        page,
        ...(continuationPages.length ? { continuationPages } : {}),
      };
    }
  }
  if (
    mime ===
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ) {
    const slide = ranges[0]?.source?.slide;
    if (
      typeof slide === 'number' &&
      Number.isSafeInteger(slide) &&
      slide > 0 &&
      ranges.every(
        (range) =>
          range.source?.slide === slide &&
          range.source.slideOrderVerified === true,
      )
    )
      return { kind: 'slide', slide };
  }
  if (
    mime ===
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mime === 'application/vnd.ms-excel'
  ) {
    if (
      !ranges.length &&
      typeof worksheet?.sheet === 'string' &&
      worksheet.sheet.trim() &&
      typeof worksheet.cellRange === 'string' &&
      /^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/.test(
        worksheet.cellRange,
      )
    )
      return { kind: 'sheet', ...worksheet };
    const sheet = ranges[0]?.source?.sheet;
    if (
      sheet?.trim() &&
      ranges.every((range) => range.source?.sheet === sheet)
    ) {
      const cellRange =
        ranges.length === 1 ? worksheetCellRange(ranges[0]) : undefined;
      return { kind: 'sheet', sheet, ...(cellRange ? { cellRange } : {}) };
    }
  }
  return { kind: 'original' };
}

function worksheetCellRange({ source }: ChunkRange): string | undefined {
  if (
    !source?.worksheetColumns ||
    !source.tableId ||
    source.rowStart !== 1
  )
    return;
  const first = source.tableRowStart;
  const last = source.tableRowEnd;
  const left = source.tableColumn ?? 1;
  const right = source.tableColumn ?? source.worksheetColumns;
  if (
    ![first, last, left, right, source.rowEnd].every(
      Number.isSafeInteger,
    ) ||
    !first ||
    !last ||
    !source.rowEnd ||
    first < 1 ||
    last < first ||
    last > source.rowEnd ||
    left < 1 ||
    right > source.worksheetColumns ||
    right > 16384 ||
    last > 1048576
  )
    return;

  const start = excelColumn(left) + first;
  const end = excelColumn(right) + last;
  return start === end ? start : `${start}:${end}`;
}

function excelColumn(index: number): string {
  let result = '';
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}
