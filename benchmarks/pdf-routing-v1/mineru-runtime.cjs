const { load } = require("../../apps/api/test/ingestion/runtime.cjs");
const { verifyOutputPages } = require("./routes.cjs");

const { MineruHttp } = load("documents/parsing/mineru/mineru-http.js");
const { mineruArchive } = load("documents/parsing/mineru/mineru-archive.js");
const { mineruResult } = load("documents/parsing/mineru/mineru-result.js");
const maxBytes = 64 * 1024 * 1024;

async function requestRun(
  http,
  base,
  file,
  bytes,
  mode,
  pages,
  pageCount,
  tier,
) {
  const signal = AbortSignal.timeout(tier === "standard" ? 600_000 : 180_000);
  const start = performance.now();
  const input = { file_name: file, bytes: bytes.length };
  if (pages.length !== pageCount) input.page_range = pages.join(",");
  const created = await http.json(
    "/v1/tasks",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        files: [input],
        tier,
        ocr_mode: mode,
        output_formats: ["default"],
      }),
    },
    signal,
  );
  if (
    !created.task_id ||
    created.files?.length !== 1 ||
    !created.files[0].upload
  )
    throw new Error("Invalid local MinerU create response");

  const upload = created.files[0].upload;
  await http.request(
    new URL(upload.url, base).href,
    { method: "PUT", headers: upload.headers, body: bytes },
    signal,
  );
  const archive = await http.result(created.task_id, signal);
  return {
    archive,
    taskId: created.task_id,
    elapsedMs: Math.round(performance.now() - start),
  };
}

async function normalizedRun(files, file, pages) {
  const raw = JSON.parse(files.get("structured_content.json").toString("utf8"));
  const actualPages = raw.pages.map(({ page_idx }) => page_idx + 1);
  verifyOutputPages(actualPages, pages);
  const doc = await mineruResult(
    files,
    file,
    {
      documentId: "pdf-routing-fixture",
      uploadAsset: async ({ type, fileName }) => ({
        type,
        objectKey: `assets/${fileName}`,
        url: `/asset/${fileName}`,
      }),
    },
    1000,
  );
  return {
    actualPages,
    fullDocument: raw.is_full_document,
    resolvedMode: doc.provenance.mode,
    tier: doc.provenance.tier,
    version: doc.provenance.version,
    quality: doc.quality,
    rawBlocks: raw.pages,
    blocks: doc.blocks,
    evidence: doc.evidence,
  };
}

function mineruRuntime(base) {
  const target = new URL(base);
  if (
    target.origin !== base ||
    target.hostname !== "127.0.0.1" ||
    target.protocol !== "http:"
  )
    throw new Error("Expected a loopback MinerU HTTP origin");
  const http = new MineruHttp({
    base,
    key: "",
    origins: [],
    maxBytes,
    pollMs: 250,
  });
  return async (file, bytes, mode, pages, pageCount, tier = "flash") => {
    const run = await requestRun(
      http,
      base,
      file,
      bytes,
      mode,
      pages,
      pageCount,
      tier,
    );
    return { ...run, files: await mineruArchive(run.archive, maxBytes) };
  };
}

module.exports = { mineruRuntime, normalizedRun };
