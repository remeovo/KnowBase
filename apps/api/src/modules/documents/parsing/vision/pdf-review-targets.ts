export const maxPdfReviewText = 8000;
const maxTargets = 6;

export interface PdfReviewTarget {
  id: string;
  ocr: string;
  line: number;
  column?: number;
}

/** Locate each reading in the submitted OCR, preserving signs and units. */
export function pdfReviewTargets(ocr: string): PdfReviewTarget[] {
  const candidates = ocr
    .split(/\r?\n/u)
    .flatMap((raw, index) => {
      const text = raw.trim();
      const line = index + 1;
      if (/^<\/?(?:table|tr|tbody|thead)>$/iu.test(text)) return [];
      if (!text.startsWith('|') || !text.endsWith('|'))
        return [{ line, ocr: text }];
      return text
        .slice(1, -1)
        .split(/(?<!\\)\|/u)
        .map((cell, column) => ({
          line,
          column: column + 1,
          ocr: cell.trim(),
        }));
    })
    .filter(
      ({ ocr: value }) => value.length <= 350 && /[\p{L}\p{N}]/u.test(value),
    );
  // In Markdown tables, check numeric data cells first. Keep room for context or text.
  const numericCells = candidates.filter(
    (value) => 'column' in value && /\p{N}/u.test(value.ocr),
  );
  const other = candidates.filter((value) => !numericCells.includes(value));
  const numericLimit = maxTargets - Number(other.length > 0);
  return [...numericCells.slice(0, numericLimit), ...other]
    .slice(0, maxTargets)
    .map((target, index) => ({ ...target, id: `f${index + 1}` }));
}
