const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { verifyOutputPages } = require("./routes.cjs");
const manifest = require("./followup-manifest.json");

const normalizedText = (blocks) =>
  blocks.map(({ text }) => text.normalize("NFKC")).join("\n");
const firstPageGrid =
  /\| Station \| Offset \(mm\) \| Disposition \|[^]*\| North Gate \| 1\.80 \| Cleared \|/u;
const continuationCells =
  /\| Delta Pier \| -4\.80 \| Pending \|[^]*\| South Mill \|\s*\| Not measured \|[^]*\| West Dock \| 0\.00 \| Cleared \|/u;

function scanChecks(blocks) {
  const [first, second, third] = [1, 2, 3].map((page) =>
    blocks.filter((block) => block.source?.page === page),
  );
  const secondText = normalizedText(second);
  return {
    nativeTable: firstPageGrid.test(normalizedText(first)),
    continuationText:
      /Delta Pier[^\n]*-4\.80[^\n]*Pending/u.test(secondText) &&
      /South Mill[^\n]*Not measured/u.test(secondText) &&
      /West Dock[^\n]*0\.00[^\n]*Cleared/u.test(secondText),
    continuationCells: second.some(
      (block) => block.kind === "table" && continuationCells.test(block.text),
    ),
    headerFromPage1: second.some(
      (block) =>
        block.kind === "table" &&
        block.source.tableHeaderPage === 1 &&
        /Station.*Offset \(mm\).*Disposition/u.test(block.text),
    ),
    independentTable: third.some(
      (block) =>
        block.kind === "table" &&
        block.source.tableHeaderPage === undefined &&
        /\| Station \| Shift \| Disposition \|[^]*\| Delta Pier \| Night \| Closed \|/u.test(
          block.text,
        ),
    ),
  };
}

function slipChecks(blocks) {
  const [first, second] = [1, 2].map((page) =>
    normalizedText(blocks.filter((block) => block.source?.page === page)),
  );
  return {
    slipReference: /Pump inspection[^]*Reference: Birch Harbor/u.test(first),
    afterHoursLimit: /After-hours service[^]*Response limit: 53 minutes/u.test(
      second,
    ),
  };
}

const [output, option] = process.argv.slice(2);
if (!output || (option !== undefined && option !== "--repair"))
  throw new Error("Usage: followup-score.cjs COMPARISON_OUTPUT [--repair]");
const variants =
  option === "--repair"
    ? ["whole", "repaired"]
    : ["whole", "assembled", "whole-ocr"];
const results = {};
for (const [file, { sha256, pageCount }] of Object.entries(manifest)) {
  const byVariant = {};
  for (const variant of variants) {
    const doc = JSON.parse(
      readFileSync(join(output, `${file}.${variant}.json`), "utf8"),
    );
    if (doc.sha256 !== sha256 || doc.fullDocument !== true)
      throw new Error(`Unexpected original or document scope for ${file}`);
    verifyOutputPages(
      doc.actualPages,
      Array.from({ length: pageCount }, (_, index) => index + 1),
    );
    byVariant[variant] = {
      issues: doc.quality.issues.map(({ code, page }) => ({ code, page })),
      checks:
        file === "scanned-continuation.pdf"
          ? scanChecks(doc.blocks)
          : slipChecks(doc.blocks),
    };
  }
  results[file] = byVariant;
}
console.log(JSON.stringify(results, null, 2));
