const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { load } = require("../../apps/api/test/ingestion/runtime.cjs");

const { PdfTableNormalizer, renderPdfTable } = load(
  "documents/parsing/pdf/pdf-table-normalizer.js",
);

function singleTable(doc, pageNumber) {
  const page = doc.rawBlocks.find(
    ({ page_idx }) => page_idx + 1 === pageNumber,
  );
  const tables = page?.blocks.filter(({ type }) => type === "table");
  if (tables?.length !== 1)
    throw new Error("Expected one table per continuation page");
  return tables[0];
}

function linkGrid(repairedBytes, geometry) {
  const digest = createHash("sha256").update(repairedBytes).digest("hex");
  if (geometry.repairedResultSha256 !== digest)
    throw new Error("Grid verification used a different repaired result");
  const doc = JSON.parse(repairedBytes);
  const { page, previousPage, cells } = geometry;
  if (
    !doc.retry?.applied ||
    !doc.retry.pages.includes(page) ||
    previousPage + 1 !== page
  )
    throw new Error(
      "Expected an applied OCR retry and the adjacent header page",
    );

  const first = singleTable(doc, previousPage);
  const current = singleTable(doc, page);
  const captions = (block) =>
    (block.captions ?? []).map(({ content }) => content);
  const normalizer = new PdfTableNormalizer();
  normalizer.normalize(first.content, captions(first), previousPage, 1);
  // Markdown represents the first data row provisionally. Only accept the
  // result when normalization recovers the original header and keeps all rows.
  const candidate = normalizer.normalize(
    renderPdfTable(cells),
    captions(current),
    page,
    1,
  );
  if (candidate.headerPage !== previousPage)
    throw new Error(
      "No compatible explicit continuation with a verified header",
    );
  return {
    file: doc.file,
    source: { page, tableHeaderPage: candidate.headerPage, bbox: current.bbox },
    caption: captions(current).join(" "),
    reviewOnly: true,
    issues: candidate.issues,
    table: candidate.content,
    cells,
    geometry,
  };
}

if (require.main === module) {
  const [repaired, grid] = process.argv.slice(2);
  if (!repaired || !grid)
    throw new Error("Usage: link-grid.cjs REPAIRED_JSON GRID_JSON");
  console.log(
    JSON.stringify(
      linkGrid(readFileSync(repaired), JSON.parse(readFileSync(grid))),
      null,
      2,
    ),
  );
}

module.exports = { linkGrid };
