const { writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { gainedText, pagesForOcr, replacePages } = require("./repair.cjs");

async function runRepairs(inputs, output, request, normalize) {
  for (const { file, bytes, frozen, pages } of inputs) {
    const allPages = pages.map(({ page }) => page);
    const stem = join(output, file);
    const whole = await request(
      file,
      bytes,
      "auto",
      allPages,
      frozen.pageCount,
    );
    await writeFile(`${stem}.whole.zip`, whole.archive);
    const baseline = await normalize(whole.files, file, allPages);
    await writeFile(
      `${stem}.whole.json`,
      JSON.stringify(
        {
          file,
          sha256: frozen.sha256,
          taskId: whole.taskId,
          elapsedMs: whole.elapsedMs,
          ...baseline,
        },
        null,
        2,
      ),
    );
    const selected = pagesForOcr(baseline, pages);
    let result = baseline;
    let retryReport;
    if (selected.length) {
      const retry = await request(
        file,
        bytes,
        "ocr",
        selected,
        frozen.pageCount,
      );
      await writeFile(`${stem}.retry.zip`, retry.archive);
      const candidate = await normalize(retry.files, file, selected);
      const applied = gainedText(candidate, selected);
      retryReport = {
        pages: selected,
        taskId: retry.taskId,
        elapsedMs: retry.elapsedMs,
        applied,
      };
      if (applied)
        result = await normalize(
          replacePages(whole.files, retry.files, allPages, selected),
          file,
          allPages,
        );
    }
    await writeFile(
      `${stem}.repaired.json`,
      JSON.stringify(
        {
          file,
          sha256: frozen.sha256,
          baselineTaskId: whole.taskId,
          retry: retryReport,
          ...result,
        },
        null,
        2,
      ),
    );
    console.log(file, baseline.resolvedMode, retryReport ?? "no retry");
  }
}

module.exports = { runRepairs };
