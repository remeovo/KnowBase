import { alignedOcrGrid } from './aligned-ocr-grid';
import { pdfOcrForm } from './pdf-ocr-form';
import { parseTable } from '../../../ingestion/tables/parse-table';

export interface NormalizedPdfTable {
  content: string;
  headerPage?: number;
  issues: Array<{ code: string; message: string }>;
}
export const PDF_TABLE_STRATEGY = 'pdf-tables-v4';

interface Grid {
  rows: string[][];
  aligned: boolean;
  caption?: string;
}
export const canonicalPdfTableText = (text: string) =>
  text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
export const pdfContinuationSuffix =
  /\s*(?:\(continued\)|（续）|\(续\)|续表)\s*$/iu;
const captionKey = (captions: string[]) =>
  canonicalPdfTableText(captions.join(' '))
    .replace(pdfContinuationSuffix, '')
    .trim();
const rowText = (row: string[]) =>
  `| ${row.map((text) => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ')} |`;
const renderMarkdown = (rows: string[][]) =>
  [
    rowText(rows[0]),
    rowText(rows[0].map(() => '---')),
    ...rows.slice(1).map(rowText),
  ].join('\n');

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function renderPdfTable(
  rows: string[][],
  caption?: string,
  mergedTitle?: string,
): string {
  if (!caption && !mergedTitle) return renderMarkdown(rows);
  const title = mergedTitle
    ? `<tr><th colspan="${rows[0].length}">${escapeHtml(mergedTitle)}</th></tr>`
    : '';
  const captionHtml = caption
    ? `<caption>${escapeHtml(caption)}</caption>`
    : '';
  return `<table>${captionHtml}<thead>${title}<tr>${rows[0].map((cell) => `<th>${escapeHtml(cell)}</th>`).join('')}</tr></thead><tbody>${rows
    .slice(1)
    .map(
      (row) =>
        `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`,
    )
    .join('')}</tbody></table>`;
}

/** Merged grids retain their incoming structure. Only unmerged grids participate in header carryover. */
export function pdfTableGrid(
  content: string,
): Grid | 'explicit-spans' | undefined {
  if (content.length > 4194304) return;
  const aligned = alignedOcrGrid(content);
  if (aligned) return { ...aligned, aligned: true };
  try {
    const table = parseTable(content);
    const occupied = table.cells.reduce(
      (total, cell) => total + cell.rowSpan * cell.columnSpan,
      0,
    );
    if (occupied !== table.rowCount * table.columnCount) return;
    if (
      table.cells.some(
        (cell) => cell.rowSpan !== 1 || cell.columnSpan !== 1,
      )
    )
      return 'explicit-spans';
    if (
      table.headerRows.length !== 1 ||
      table.headerRows[0] !== 1 ||
      table.rowCount < 2
    )
      return;
    const rows = Array.from({ length: table.rowCount }, () =>
      Array<string>(table.columnCount),
    );
    for (const cell of table.cells)
      rows[cell.row - 1][cell.column - 1] = cell.text;
    return {
      rows,
      aligned: false,
      ...(table.caption ? { caption: table.caption } : {}),
    };
  } catch {
    return;
  }
}

/** Explicit continuation captions permit header carryover; pages and physical tables stay separate. */
export class PdfTableNormalizer {
  private previous?: {
    page: number;
    caption: string;
    header: string[];
    headerPage: number;
  };

  constructor(private readonly recoverOcrForms = false) {}

  normalize(
    content: string,
    captions: string[],
    page: number,
    tablesOnPage: number,
  ): NormalizedPdfTable {
    const result: NormalizedPdfTable = { content, issues: [] };
    const parsed = pdfTableGrid(content);
    const key = captionKey(captions);
    const previous = this.previous;
    this.previous = undefined;
    if (!parsed) {
      const form =
        this.recoverOcrForms && !captions.length && pdfOcrForm(content);
      if (form)
        return {
          content: form,
          issues: [
            {
              code: 'PDF_OCR_FORM_REVIEW',
              message:
                'OCR form instructions were grouped by printed step labels. Verify the steps and fields against the original.',
            },
          ],
        };
      result.issues.push({
        code: 'PDF_TABLE_STRUCTURE_REVIEW',
        message:
          'PDF table has no verified rectangular cell structure; compare with the original image.',
      });
      return result;
    }
    if (parsed === 'explicit-spans') {
      result.issues.push({
        code: 'PDF_TABLE_EXPLICIT_SPANS_REVIEW',
        message:
          'The parser reported merged cells. Compare their boundaries with the original table.',
      });
      return result;
    }
    const { rows } = parsed;
    const isContinuation = pdfContinuationSuffix.test(
      canonicalPdfTableText(captions.join(' ')),
    );
    const compatible =
      tablesOnPage === 1 &&
      previous?.page === page - 1 &&
      key.length > 0 &&
      key === previous.caption &&
      previous.header.length === rows[0].length;
    if (isContinuation && compatible) {
      const sameHeader = rows[0].every(
        (cell, index) =>
          canonicalPdfTableText(cell) ===
          canonicalPdfTableText(previous.header[index]),
      );
      const firstDataRow = rows[1];
      if (
        sameHeader &&
        firstDataRow?.[0] === '' &&
        firstDataRow.some(Boolean)
      )
        result.issues.push({
          code: 'PDF_TABLE_SPLIT_ROW_REVIEW',
          message:
            'The first data row on this continuation page has no leading cell value. Compare it with the preceding page before treating it as a separate row.',
        });
      if (!sameHeader) {
        // A numeric first row cannot safely be treated as an all-text header. Other cases remain ambiguous.
        const dataLike = rows[0].some((cell) =>
          /^[-+]?\d[\d,]*(?:\.\d+)?(?:\s*[%¥$元万]*)?$/u.test(cell.trim()),
        );
        if (dataLike) {
          rows.unshift(previous.header);
          result.headerPage = previous.headerPage;
          result.issues.push({
            code: 'PDF_TABLE_HEADER_CARRIED',
            message: `Table header copied from page ${previous.headerPage} under an explicit continuation caption; verify against both pages.`,
          });
        } else {
          result.issues.push({
            code: 'PDF_TABLE_CONTINUATION_REVIEW',
            message:
              'Continuation header differs from the previous page; no header was guessed.',
          });
        }
      }
    } else if (isContinuation) {
      result.issues.push({
        code: 'PDF_TABLE_CONTINUATION_REVIEW',
        message:
          'Continuation has no unique compatible table on the adjacent page; no header was borrowed.',
      });
    }
    if (parsed.aligned)
      result.issues.push({
        code: 'PDF_TABLE_ALIGNED_TEXT_REVIEW',
        message: parsed.caption
          ? 'Verify column boundaries and values against the original. OCR supplied title text without cell boundaries. Check whether the title belongs to a merged cell.'
          : 'Aligned OCR table converted into explicit cells; verify column boundaries and values against the original.',
      });
    if (
      !result.headerPage &&
      rows[0].some((cell) => /^[-+]?\d[\d,]*(?:\.\d+)?$/u.test(cell.trim()))
    )
      result.issues.push({
        code: 'PDF_TABLE_HEADER_REVIEW',
        message:
          'The proposed table header contains standalone numeric values and may be a data row; no missing header was guessed.',
      });
    if (parsed.aligned || result.headerPage)
      result.content = renderPdfTable(rows, parsed.caption);
    // Do not propagate uncertain numeric headers or unresolved continuations to another page.
    if (
      tablesOnPage === 1 &&
      key &&
      !result.issues.some(
        (issue) => issue.code === 'PDF_TABLE_CONTINUATION_REVIEW',
      ) &&
      rows[0].every((cell) => !/\d/u.test(cell))
    )
      this.previous = {
        page,
        caption: key,
        header: rows[0],
        headerPage: result.headerPage ?? page,
      };
    return result;
  }
}
