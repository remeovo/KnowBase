const { createHash } = require("node:crypto");

const rasterThreshold = 0.1;

function verifyInput(bytes, probe, frozen) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== frozen.sha256 || digest !== probe?.sha256)
    throw new Error("PDF digest differs from manifest or inventory");
  if (
    probe.pages?.length !== frozen.pageCount ||
    !probe.pages.every(
      ({ page, text, maxRasterFraction }, index) =>
        page === index + 1 &&
        typeof text === "string" &&
        Number.isFinite(maxRasterFraction) &&
        maxRasterFraction >= 0 &&
        maxRasterFraction <= 1,
    )
  )
    throw new Error("Invalid original page inventory");
}

function pageRuns(pages) {
  const runs = [];
  for (const { page, text, maxRasterFraction } of pages) {
    const mode =
      !text.trim() || maxRasterFraction >= rasterThreshold ? "ocr" : "txt";
    const last = runs.at(-1);
    if (last?.mode === mode) last.pages.push(page);
    else runs.push({ mode, pages: [page] });
  }
  return runs;
}

function verifyOutputPages(actual, requested) {
  if (
    actual.length !== requested.length ||
    !actual.every((page, index) => page === requested[index])
  )
    throw new Error(
      `Unexpected original pages. Requested ${requested}, got ${actual}`,
    );
}

module.exports = { verifyInput, pageRuns, verifyOutputPages };
