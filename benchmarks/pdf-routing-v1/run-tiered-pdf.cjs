const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { mineruRuntime, normalizedRun } = require("./mineru-runtime.cjs");
const { verifyInput } = require("./routes.cjs");
const { pagesForOcr, gainedText, replacePages } = require("./repair.cjs");
const { standardPageGroups } = require("./standard-pages.cjs");

const readJson = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

async function runDocument(file, bytes, inventory, output, request) {
  const pages = inventory.map(({ page }) => page);
  const stem = path.join(output, file);
  const parse = async (tier, mode, selected, label) => {
    const run = await request(file, bytes, mode, selected, pages.length, tier);
    const parsed = await normalizedRun(run.files, file, selected);
    assert.equal(parsed.tier, tier);
    if (mode !== "auto") assert.equal(parsed.resolvedMode, mode);
    await fs.writeFile(`${stem}.${label}.zip`, run.archive, { mode: 0o600 });
    return {
      files: run.files,
      result: { ...parsed, elapsedMs: run.elapsedMs, taskId: run.taskId },
    };
  };

  const baseline = await parse("flash", "auto", pages, "auto");
  const retries = pagesForOcr(baseline.result, inventory);
  let draft = baseline.result;
  let retry;
  if (retries.length) {
    const run = await parse("flash", "ocr", retries, "retry");
    const recovered = retries.filter((page) => gainedText(run.result, [page]));
    retry = { ...run.result, recovered };
    // The existing merge contract validates exact page coverage and resources.
    if (recovered.length === retries.length) {
      const merged = replacePages(baseline.files, run.files, pages, retries);
      draft = await normalizedRun(merged, file, pages);
    }
  }

  const groups = standardPageGroups(draft, inventory, retries);
  const standard = [];
  for (const { mode, pages: selected } of groups) {
    try {
      const candidate = await parse(
        "standard",
        mode,
        selected,
        `standard-${mode}`,
      );
      standard.push({
        mode,
        pages: selected,
        state: "needs_review",
        result: candidate.result,
      });
    } catch (error) {
      standard.push({
        mode,
        pages: selected,
        state: "failed",
        error: error.message,
      });
    }
  }
  const outsideRetry = ({ source }) => !retries.includes(source.page);
  const retainedOtherPageBlocks =
    JSON.stringify(baseline.result.blocks.filter(outsideRetry)) ===
    JSON.stringify(draft.blocks.filter(outsideRetry));
  return {
    file,
    baseline: baseline.result,
    retry,
    draft,
    standard,
    retainedOtherPageBlocks,
  };
}

async function main([base, frozenPath, inventoryPath, output, ...pdfs]) {
  assert.ok(
    pdfs.length && output,
    "Provide frozen plan, original inventory, output directory and PDFs",
  );
  const frozen = (await readJson(frozenPath)).documents.filter(
    (item) => !item.variant,
  );
  const inventory = await readJson(inventoryPath);
  const originals = new Map(pdfs.map((file) => [path.basename(file), file]));
  assert.deepEqual(
    [...originals.keys()].sort(),
    frozen.map(({ id }) => id).sort(),
  );
  const report = path.join(output, "report.private.json");
  const rows = [];
  const request = mineruRuntime(base);
  await fs.mkdir(output, { mode: 0o700 });
  for (const { id, originalSha256, pages } of frozen) {
    const bytes = await fs.readFile(originals.get(id));
    verifyInput(bytes, inventory[id], {
      sha256: originalSha256,
      pageCount: pages,
    });
    const result = await runDocument(
      id,
      bytes,
      inventory[id].pages,
      output,
      request,
    );
    rows.push(result);
    await fs.writeFile(report, JSON.stringify(rows, null, 2) + "\n", {
      mode: 0o600,
    });
    console.log(
      id,
      "OCR",
      result.retry?.recovered ?? [],
      "Standard",
      result.standard.map(({ pages, state }) => ({ pages, state })),
    );
  }
  if (
    rows.some(({ standard }) =>
      standard.some(({ state }) => state === "failed"),
    )
  )
    process.exitCode = 1;
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
