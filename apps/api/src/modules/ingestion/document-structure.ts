import type { TableData } from './tables/table.types';

export interface SourceLocation {
  startMs?: number;
  endMs?: number;
  page?: number;
  pdfFooter?: true;
  slide?: number;
  slideOrderVerified?: boolean;
  // Chart ordinal within the parser's slide output, independent of other blocks.
  slideChart?: number;
  // Unique original HTML id that identifies the enclosing text in a frozen snapshot.
  webAnchor?: string;
  sheet?: string;
  worksheetColumns?: number;
  rowStart?: number;
  rowEnd?: number;
  blockIndex?: number;
  bbox?: number[];
  partition?: number;
  // Logical rows within a parsed table; never presented as original sheet rows.
  tableId?: string;
  tableRowStart?: number;
  tableRowEnd?: number;
  // Cell fallback uses a one-based logical column and UTF-16 offsets in visible cell text.
  tableColumn?: number;
  tableCellStart?: number;
  tableCellEnd?: number;
  // When an explicit PDF continuation borrows a header, keep its actual source page.
  tableHeaderPage?: number;
  // A reviewed data row has cells sourced from a second PDF page.
  tableContinuation?: { row: number; page: number };
}

export function tableSourceForRows(
  source: SourceLocation | undefined,
  rowStart?: number,
  rowEnd?: number,
): SourceLocation | undefined {
  const continuation = source?.tableContinuation;
  if (!continuation) return source;
  if (
    rowStart !== undefined &&
    rowEnd !== undefined &&
    rowStart <= continuation.row &&
    continuation.row <= rowEnd
  )
    return source;
  const result = { ...source };
  delete result.tableContinuation;
  return result;
}

// Offsets are UTF-16 positions in the stored Markdown, never binary file offsets.
export interface SourceSection {
  start: number;
  end: number;
  source: SourceLocation;
}

export interface DocumentBlock {
  kind: 'heading' | 'paragraph' | 'list' | 'table' | 'code' | 'equation';
  text: string;
  start: number;
  end: number;
  headingPath: string[];
  source?: SourceLocation;
  table?: TableData;
  // Persisted blocks refer to the canonical table stored once in content.tables.
  tableId?: string;
}

export const PARSE_STRATEGY = 'structured-markdown-v1';

export function validateSections(
  markdown: string,
  sections: SourceSection[],
): void {
  let previousEnd = 0;
  for (const section of sections) {
    if (
      !Number.isInteger(section.start) ||
      !Number.isInteger(section.end) ||
      section.start < previousEnd ||
      section.end <= section.start ||
      section.end > markdown.length
    ) {
      throw new Error('invalid or overlapping Markdown source section');
    }
    previousEnd = section.end;
  }
}
