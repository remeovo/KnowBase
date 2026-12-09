const { mkdir, readFile, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { parserRuntime } = require("../../apps/api/test/ingestion/runtime.cjs");
const { verifyInput, pageRuns } = require("./routes.cjs");
const { assemble } = require("./assemble.cjs");
const { runRepairs } = require("./repair-run.cjs");
const baselineManifest = require("./manifest.json");
const followupManifest = require("./followup-manifest.json");

const { mineruRuntime, normalizedRun } = require("./mineru-runtime.cjs");

async function main([port, originals, fixtures, output, option]) {
  const followup = option === "--followup";
  const repair = option === "--repair";
  const manifest = repair
    ? { ...baselineManifest, ...followupManifest }
    : followup
      ? followupManifest
      : baselineManifest;
  if (
    !/^\d{1,5}$/.test(port ?? "") ||
    Number(port) < 1 ||
    Number(port) > 65535 ||
    !originals ||
    !fixtures ||
    !output ||
    (option !== undefined && !followup && !repair)
  )
    throw new Error(
      "Usage: compare.cjs LOOPBACK_PORT ORIGINALS FIXTURES NEW_OUTPUT [--followup|--repair]",
    );
  const base = `http://127.0.0.1:${port}`;
  const probe = JSON.parse(
    await readFile(join(fixtures, "inventory.json"), "utf8"),
  );
  const inputs = await Promise.all(
    Object.entries(manifest).map(async ([file, frozen]) => {
      const bytes = await readFile(
        join(
          Object.hasOwn(followupManifest, file) || file === "mixed.pdf"
            ? fixtures
            : originals,
          file,
        ),
      );
      verifyInput(bytes, probe[file], frozen);
      return { file, bytes, frozen, pages: probe[file].pages };
    }),
  );
  await mkdir(output);
  const request = mineruRuntime(base);
  if (repair) {
    await runRepairs(inputs, output, request, normalizedRun);
    return;
  }
  const { parser } = parserRuntime({ DOCUMENT_PARSER: "native" });
  for (const { file, bytes, frozen, pages } of inputs) {
    const native = await parser.parse(bytes, file, "pdf-routing-native");
    await writeFile(
      join(output, `${file}.native.json`),
      JSON.stringify(
        {
          ready: native.ready,
          sections: native.sections.map(({ start, end, source }) => ({
            source,
            text: native.markdown.slice(start, end),
          })),
        },
        null,
        2,
      ),
    );
    const runs = [
      { name: "whole", mode: "auto", pages: pages.map(({ page }) => page) },
      ...pageRuns(pages).map((run, index) => ({
        name: `route-${index + 1}`,
        ...run,
      })),
    ];
    if (followup)
      runs.push({
        name: "whole-ocr",
        mode: "ocr",
        pages: pages.map(({ page }) => page),
      });
    if (file === "cross-page-table-development.pdf")
      runs.push(
        ...pages.map(({ page }) => ({
          name: `split-${page}`,
          mode: "auto",
          pages: [page],
        })),
      );
    const fragments = [];
    for (const { name, mode, pages } of runs) {
      const stem = join(output, `${file}.${name}`);
      const { archive, taskId, elapsedMs, files } = await request(
        file,
        bytes,
        mode,
        pages,
        frozen.pageCount,
      );
      await writeFile(`${stem}.zip`, archive);
      const result = await normalizedRun(files, file, pages);
      if (followup && name.startsWith("route-"))
        fragments.push({ files, pages, mode, taskId });
      await writeFile(
        `${stem}.json`,
        JSON.stringify(
          {
            file,
            sha256: frozen.sha256,
            name,
            requestedMode: mode,
            requestedPages: pages,
            taskId,
            elapsedMs,
            ...result,
          },
          null,
          2,
        ),
      );
      console.log(
        file,
        name,
        mode,
        pages.join(","),
        result.resolvedMode,
        elapsedMs,
      );
    }
    if (followup) {
      const merged = assemble(fragments, frozen.pageCount);
      const result = await normalizedRun(
        merged,
        file,
        pages.map(({ page }) => page),
      );
      const origins = fragments.map(({ pages, mode, taskId }) => ({
        pages,
        mode,
        taskId,
      }));
      await writeFile(
        join(output, `${file}.assembled.json`),
        JSON.stringify(
          {
            file,
            sha256: frozen.sha256,
            origins,
            ...result,
          },
          null,
          2,
        ),
      );
    }
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
