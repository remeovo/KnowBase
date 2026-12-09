const assert = require("node:assert/strict");
const { test } = require("node:test");
const { standardPageGroups } = require("./standard-pages.cjs");

const original = [
  { page: 1, text: "native", maxRasterFraction: 0 },
  { page: 2, text: "", maxRasterFraction: 1 },
  { page: 3, text: "", maxRasterFraction: 0 },
  { page: 4, text: "existing", maxRasterFraction: 0 },
];

test("selects only pages with unresolved table, form or missing content signals", () => {
  const result = {
    resolvedMode: "auto-with-local-ocr",
    quality: {
      issues: [
        { code: "PDF_TABLE_HEADER_CARRIED", page: 1 },
        { code: "PDF_OCR_FORM_REVIEW", page: 2 },
        { code: "PDF_TABLE_ALIGNED_TEXT_REVIEW", page: 2 },
        { code: "NO_PAGE_TEXT", page: 3 },
        { code: "IMAGE_ONLY_EQUATION", page: 4 },
      ],
    },
  };
  assert.deepEqual(standardPageGroups(result, original, [2]), [
    { mode: "txt", pages: [1] },
    { mode: "ocr", pages: [2] },
  ]);
});

test("preserves OCR mode on scanned documents and skips a clean result", () => {
  assert.deepEqual(
    standardPageGroups(
      {
        resolvedMode: "ocr",
        quality: {
          issues: [
            { code: "PDF_TABLE_STRUCTURE_REVIEW", page: 1 },
            { code: "NO_PAGE_TEXT" },
          ],
        },
      },
      original,
      [],
    ),
    [{ mode: "ocr", pages: [1] }],
  );
  assert.deepEqual(
    standardPageGroups(
      { resolvedMode: "txt", quality: { issues: [] } },
      original,
      [],
    ),
    [],
  );
});
