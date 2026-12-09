const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { gainedText, pagesForOcr, replacePages } = require("./repair.cjs");
const { linkGrid } = require("./link-grid.cjs");

test("retries only pages with a no-text issue, no native text and a raster image", () => {
  const inventory = [
    { page: 1, text: "native body", maxRasterFraction: 0.055 },
    { page: 2, text: "", maxRasterFraction: 1 },
    { page: 3, text: "", maxRasterFraction: 0 },
    { page: 4, text: "hidden layer", maxRasterFraction: 1 },
  ];
  const whole = {
    fullDocument: true,
    resolvedMode: "txt",
    quality: {
      issues: [2, 3, 4].map((page) => ({ code: "NO_PAGE_TEXT", page })),
    },
  };
  assert.deepEqual(pagesForOcr(whole, inventory), [2]);
  assert.deepEqual(
    pagesForOcr({ ...whole, resolvedMode: "ocr" }, inventory),
    [],
  );
});

test("candidate requires page body text from OCR on each requested page", () => {
  const retry = {
    resolvedMode: "ocr",
    rawBlocks: [
      { page_idx: 1, blocks: [{ type: "table", content: "Offset -4.80" }] },
    ],
  };
  assert.equal(gainedText(retry, [2]), true);
  assert.equal(gainedText(retry, [2, 3]), false);
  retry.rawBlocks[0].blocks[0].type = "footer";
  assert.equal(gainedText(retry, [2]), false);
});

function result(pages, mode, full, content) {
  const document = {
    pages: pages.map((page) => ({
      page_idx: page - 1,
      blocks: [{ type: "text", content }],
    })),
    is_full_document: full,
    metadata: { document: { page_count: 3 } },
    extensions: { mineru: { tier: "flash", parse_mode: mode } },
  };
  return new Map([
    ["structured_content.json", Buffer.from(JSON.stringify(document))],
    [
      "middle_json.json",
      Buffer.from(
        JSON.stringify({
          schema: "docvortex.middle",
          schema_version: "2.0",
          ...document,
        }),
      ),
    ],
    ["markdown.md", Buffer.from(content)],
    ...pages.map((page) => [
      `images/page_${page - 1}_1.jpg`,
      Buffer.from(content),
    ]),
  ]);
}

test("replaces only selected pages in both representations and their page-local images", () => {
  const base = result([1, 2, 3], "txt", true, "base");
  const retry = result([2], "ocr", false, "retry");
  const merged = replacePages(base, retry, [1, 2, 3], [2]);
  for (const name of ["structured_content.json", "middle_json.json"]) {
    const doc = JSON.parse(merged.get(name));
    assert.equal(doc.is_full_document, true);
    assert.deepEqual(doc.extensions.mineru.ocr_pages, [2]);
    assert.deepEqual(
      doc.pages.map(({ blocks }) => blocks[0].content),
      ["base", "retry", "base"],
    );
  }
  assert.equal(merged.get("images/page_0_1.jpg").toString(), "base");
  assert.equal(merged.get("images/page_1_1.jpg").toString(), "retry");
  assert.equal(base.get("images/page_1_1.jpg").toString(), "base");
  assert.match(merged.get("markdown.md").toString(), /OCR retry pages: 2/);
});

test("rejects rebased response pages, conflicting metadata and out-of-range asset paths", () => {
  const base = result([1, 2, 3], "txt", true, "base");
  assert.throws(
    () =>
      replacePages(base, result([1], "ocr", false, "retry"), [1, 2, 3], [2]),
    /Unexpected original pages/,
  );
  assert.throws(
    () =>
      replacePages(base, result([2], "txt", false, "retry"), [1, 2, 3], [2]),
    /Incompatible OCR/,
  );
  const retry = result([2], "ocr", false, "retry");
  retry.set("images/page_0_1.jpg", Buffer.from(""));
  assert.throws(
    () => replacePages(base, retry, [1, 2, 3], [2]),
    /Unverified image page/,
  );
});

test("review candidate requires a matching audit digest and explicit continuation", () => {
  const doc = {
    retry: { applied: true, pages: [2] },
    rawBlocks: [
      {
        page_idx: 0,
        blocks: [
          {
            type: "table",
            captions: [{ content: "Table 7. Mesh calibration" }],
            content:
              "| Station | Offset | Status |\n| --- | --- | --- |\n| North | 1.80 | Cleared |",
          },
        ],
      },
      {
        page_idx: 1,
        blocks: [
          {
            type: "table",
            captions: [{ content: "Table 7. Mesh calibration (continued)" }],
          },
        ],
      },
    ],
  };
  const geometry = {
    previousPage: 1,
    page: 2,
    cells: [
      ["Delta", "-4.80", "Pending"],
      ["West", "0.00", "Cleared"],
    ],
  };
  function seal() {
    const bytes = Buffer.from(JSON.stringify(doc));
    geometry.repairedResultSha256 = createHash("sha256")
      .update(bytes)
      .digest("hex");
    return bytes;
  }
  const linked = linkGrid(seal(), geometry);
  assert.deepEqual(linked.source, {
    page: 2,
    tableHeaderPage: 1,
    bbox: undefined,
  });
  assert.equal(linked.reviewOnly, true);
  doc.rawBlocks[1].blocks[0].captions = [
    { content: "Table 8. Mesh calibration" },
  ];
  assert.throws(
    () => linkGrid(Buffer.from(JSON.stringify(doc)), geometry),
    /different repaired result/,
  );
  assert.throws(
    () => linkGrid(seal(), geometry),
    /No compatible explicit continuation/,
  );
});
