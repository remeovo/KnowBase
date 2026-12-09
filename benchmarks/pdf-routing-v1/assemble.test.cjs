const assert = require("node:assert/strict");
const test = require("node:test");
const { assemble } = require("./assemble.cjs");

function fragment(
  page,
  { middlePage = page, engine = "4.2.3", imagePage = page } = {},
) {
  const payload = {
    metadata: {
      file_suffix: "pdf",
      producer: { name: "mineru", version: engine },
      document: { page_count: 2 },
    },
    is_full_document: false,
    extensions: {
      mineru: { tier: "flash", parse_mode: page === 1 ? "txt" : "ocr" },
    },
    pages: [{ page_idx: page - 1, blocks: [] }],
  };
  const middle = {
    ...payload,
    schema: "docvortex.middle",
    schema_version: "2.0",
    pages: [{ page_idx: middlePage - 1, blocks: [] }],
  };
  return {
    pages: [page],
    files: new Map([
      ["structured_content.json", Buffer.from(JSON.stringify(payload))],
      ["middle_json.json", Buffer.from(JSON.stringify(middle))],
      ["markdown.md", Buffer.from(`page ${page}`)],
      [`images/page_${imagePage - 1}.jpg`, Buffer.from(`image ${page}`)],
    ]),
  };
}

test("assembles both schemas and keeps the original image paths", () => {
  const merged = assemble([fragment(1), fragment(2)], 2);
  for (const name of ["structured_content.json", "middle_json.json"]) {
    const document = JSON.parse(merged.get(name));
    assert.equal(document.is_full_document, true);
    assert.deepEqual(
      document.pages.map(({ page_idx }) => page_idx),
      [0, 1],
    );
    assert.equal(document.extensions.mineru.parse_mode, "page-routed");
  }
  assert.equal(merged.get("images/page_1.jpg").toString(), "image 2");
  assert.equal(merged.get("markdown.md").toString(), "page 1\n\npage 2\n\n");
});

test("rejects omissions, duplicates, reordering and rebasing in either representation", () => {
  for (const runs of [
    [fragment(2)],
    [fragment(1), fragment(1)],
    [fragment(2), fragment(1)],
    [fragment(1), fragment(2, { middlePage: 1 })],
  ]) {
    assert.throws(() => assemble(runs, 2), /Unexpected original pages/);
  }
});

test("rejects different producer metadata and duplicate asset paths", () => {
  assert.throws(
    () => assemble([fragment(1), fragment(2, { engine: "other" })], 2),
    /disagree on engine or document metadata/,
  );
  assert.throws(
    () => assemble([fragment(1), fragment(2, { imagePage: 1 })], 2),
    /Duplicate image path/,
  );
});

test("normalizes one assembled document and keeps the borrowed header's source", async () => {
  const { load } = require("../../apps/api/test/ingestion/runtime.cjs");
  const { mineruResult } = load("documents/parsing/mineru/mineru-result.js");
  const runs = [fragment(1), fragment(2)];
  const content = [
    "| Station | Offset (mm) | Status |\n| --- | --- | --- |\n| North | 1.80 | Cleared |",
    "| Delta | -4.80 | Pending |\n| --- | --- | --- |\n| West | 0.00 | Cleared |",
  ];
  for (const [index, { files }] of runs.entries()) {
    const name = "structured_content.json";
    const document = JSON.parse(files.get(name));
    document.pages[0].blocks = [
      {
        type: "table",
        content: content[index],
        captions: [
          {
            content: `Table 7. Mesh calibration${index === 0 ? "" : " (continued)"}`,
          },
        ],
        image_source: `images/page_${index}.jpg`,
      },
    ];
    files.set(name, Buffer.from(JSON.stringify(document)));
  }
  const merged = await mineruResult(
    assemble(runs, 2),
    "fixture.pdf",
    {
      documentId: "pdf-routing-test",
      uploadAsset: async ({ type, fileName }) => ({
        type,
        objectKey: `assets/${fileName}`,
        url: `/asset/${fileName}`,
      }),
    },
    2,
  );
  const table = merged.blocks.find(
    ({ kind, source }) => kind === "table" && source.page === 2,
  );
  assert.equal(table.source.tableHeaderPage, 1);
  assert.match(table.text, /\| Delta \| -4\.80 \| Pending \|/);
  assert.deepEqual(
    merged.quality.issues.map(({ code }) => code),
    ["PDF_TABLE_HEADER_CARRIED"],
  );
  assert.deepEqual(
    merged.evidence.map(({ source, objectKeys }) => [source.page, objectKeys]),
    [
      [1, ["assets/images-page_0.jpg"]],
      [2, ["assets/images-page_1.jpg"]],
    ],
  );
});
