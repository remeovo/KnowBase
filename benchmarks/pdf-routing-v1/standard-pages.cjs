// Partial results stay as review evidence. This selection uses existing quality issues.
function standardPageGroups(result, originalPages, ocrRetryPages) {
  const candidates = new Set(
    result.quality.issues
      .filter(
        ({ code }) =>
          code.startsWith("PDF_TABLE_") ||
          code === "PDF_OCR_FORM_REVIEW" ||
          code === "NO_PAGE_TEXT",
      )
      .map(({ page }) => page),
  );
  const retried = new Set(ocrRetryPages);
  const groups = new Map();
  for (const { page, text, maxRasterFraction } of originalPages) {
    if (!candidates.has(page)) continue;
    const requiresOcr =
      retried.has(page) ||
      result.resolvedMode === "ocr" ||
      (!text.trim() && maxRasterFraction > 0);
    if (!requiresOcr && !text.trim()) continue;
    const mode = requiresOcr ? "ocr" : "txt";
    const pages = groups.get(mode) ?? [];
    pages.push(page);
    groups.set(mode, pages);
  }
  return [...groups].map(([mode, pages]) => ({ mode, pages }));
}

module.exports = { standardPageGroups };
