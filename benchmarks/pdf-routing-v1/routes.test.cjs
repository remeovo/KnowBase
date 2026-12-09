const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { verifyInput, pageRuns, verifyOutputPages } = require("./routes.cjs");

test("keeps neighboring pages with the same mode in the same request", () => {
  assert.deepEqual(
    pageRuns([
      { page: 1, text: "native", maxRasterFraction: 0 },
      { page: 2, text: "logo", maxRasterFraction: 0.01 },
      { page: 3, text: " ", maxRasterFraction: 0 },
      { page: 4, text: "overlay", maxRasterFraction: 0.1 },
      { page: 5, text: "native", maxRasterFraction: 0 },
    ]),
    [
      { mode: "txt", pages: [1, 2] },
      { mode: "ocr", pages: [3, 4] },
      { mode: "txt", pages: [5] },
    ],
  );
});

test("rejects stale inventory and invalid source page numbers", () => {
  const bytes = Buffer.from("fixture");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const frozen = { sha256, pageCount: 1 };
  const page = { page: 1, text: "", maxRasterFraction: 0 };
  assert.doesNotThrow(() =>
    verifyInput(bytes, { sha256, pages: [page] }, frozen),
  );
  assert.throws(
    () => verifyInput(bytes, { sha256: "stale" }, frozen),
    /digest/,
  );
  assert.throws(
    () => verifyInput(bytes, { sha256, pages: [{ ...page, page: 0 }] }, frozen),
    /inventory/,
  );
});

test("rejects omitted, rebased, reordered and duplicate result pages", () => {
  assert.doesNotThrow(() => verifyOutputPages([3, 4], [3, 4]));
  for (const actual of [[3], [1, 2], [4, 3], [3, 3]])
    assert.throws(
      () => verifyOutputPages(actual, [3, 4]),
      /Unexpected original pages/,
    );
});
