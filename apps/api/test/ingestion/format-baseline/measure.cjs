const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { verify } = require("./corpus.cjs");
const { parserRuntime } = require("../runtime.cjs");
const {
  isolatedEnvironment,
  cleanupAll,
} = require("../complex-quality/delivery-environment.cjs");
const { deliveryStores } = require("../complex-quality/delivery-stores.cjs");
const {
  assertContentPreserved,
} = require("../complex-quality/delivery-artifacts.cjs");
const { root, fingerprint, gitState } = require("../complex-quality/trace.cjs");
const { retrievalRuntime } = require("./retrieval.cjs");

const frozenManifest = path.join(
  root,
  "benchmarks/ingestion-formats-v1/freeze.json",
);
const topK = 8;

async function readFrozen(input) {
  const identity = await verify(input);
  assert.deepEqual(
    await fs.readFile(path.join(input, "manifest.json")),
    await fs.readFile(frozenManifest),
  );
  const { cases } = JSON.parse(
    await fs.readFile(path.join(input, "cases.json")),
  );
  return { identity, cases };
}

async function measure(input, output, settings, imageEvaluation, options = {}) {
  const { identity, cases } = await readFrozen(input);
  assert.ok(settings.MINERU_BASE_URL);
  const embeddingRevision = process.env.QUALITY_EMBEDDING_REVISION;
  assert.match(embeddingRevision ?? "", /^[a-f0-9]{64}$/);
  const revision = await fetch("http://127.0.0.1:11434/api/tags").then(
    (response) => response.json(),
  );
  assert.equal(
    revision.models.find((model) => model.name === "nomic-embed-text:latest")
      ?.digest,
    embeddingRevision,
  );
  await fs.mkdir(output, { mode: 0o700 });
  const report = {
    schema: "cross-format-stage-one-observations-v1",
    ...identity,
    sourceSha256: (await fingerprint(path.join(root, "apps/api/src"))).sha256,
    git: gitState(),
    ...(options.preprocessingOnly ? { preprocessingOnly: true } : {}),
    topK,
    embeddingRevision,
    visionMode: settings.IMAGE_ANALYSIS_MODE,
    ...(imageEvaluation ? { standaloneImageMode: "auto" } : {}),
    rerankMode: process.env.BGE_RERANK_URL ? "bge" : "rule",
    status: "running",
    cases: [],
  };
  const save = () =>
    fs.writeFile(
      path.join(output, "measurements.private.json"),
      JSON.stringify(report, null, 2) + "\n",
      { mode: 0o600 },
    );
  let environment, stores, retrieval;
  const created = new Set();
  try {
    await save();
    environment = await isolatedEnvironment();
    stores = await deliveryStores(environment.ports);
    retrieval = retrievalRuntime(
      environment.ports.elasticsearch,
      embeddingRevision,
      process.env.BGE_RERANK_URL,
    );
    const { parser } = parserRuntime(settings, stores.uploader);
    const imageParser = imageEvaluation
      ? parserRuntime(
          { ...settings, ...imageEvaluation.settings },
          stores.uploader,
        ).parser
      : undefined;
    for (const sample of cases) {
      const row = { id: sample.id, format: sample.format, split: sample.split };
      report.cases.push(row);
      const doc = {
        id: randomUUID(),
        generation: randomUUID(),
        contentId: randomUUID(),
        caseId: sample.id,
        title: path.parse(sample.file).name,
        fileName: sample.file,
        version: 1,
        category: null,
        team: null,
        tags: [],
      };
      created.add(doc.id);
      let stage = "parse";
      const started = performance.now();
      const selected =
        sample.format === "image" && imageParser ? imageParser : parser;
      try {
        const parsed = await selected.parse(
          await fs.readFile(path.join(input, "originals", sample.file)),
          sample.file,
          doc.id,
        );
        row.parseMs = Math.round(performance.now() - started);
        row.parsed = parsed;
        if (parsed.parser === "failed" || parsed.quality?.status === "failed")
          throw new Error("Parser reported failure");
        stage = "save";
        await stores.content.create({
          ...parsed,
          documentId: doc.id,
          contentId: doc.contentId,
          version: doc.version,
        });
        await stores.content.verifyEvidence(doc.contentId);
        const stored = await stores.content.findByContentId(doc.contentId);
        const units = await stores.evidence.page(
          doc.id,
          doc.contentId,
          0,
          10000,
        );
        assert.equal(units.length, stored.evidenceManifest.count);
        assertContentPreserved(parsed, stored, units);
        await stores.readAssets(stored.assets);
        row.saved = {
          markdown: stored.markdown,
          sections: stored.sections,
          units,
          tables: stored.tables,
        };
        stage = "index";
        row.chunks = await retrieval.index(doc, stored, stores.evidence);
        assert.ok(row.chunks.length, "No chunks indexed");
      } catch (error) {
        row.failure = { stage, message: error.message };
      }
      await save();
      if (selected === imageParser) await imageEvaluation.checkpoint(row);
      console.log(
        sample.id,
        row.failure?.stage ?? "indexed",
        row.parseMs ?? "",
      );
    }
    if (!options.preprocessingOnly) {
      for (const sample of cases) {
        const row = report.cases.find((item) => item.id === sample.id);
        row.queries = [];
        for (const [index, check] of sample.checks.entries()) {
          const query = { position: index + 1, question: check.question };
          row.queries.push(query);
          const start = performance.now();
          try {
            Object.assign(query, await retrieval.search(check.question, topK));
          } catch (error) {
            query.error = error.message;
          }
          query.elapsedMs = Math.round(performance.now() - start);
        }
        await save();
      }
    }
    report.status = "collected";
    if (report.cases.some((row) => row.failure))
      report.status = "incomplete-preprocessing";
    else if (
      report.cases.some((row) => row.queries?.some((query) => query.error))
    )
      report.status = "incomplete-retrieval";
  } catch (error) {
    report.status = "interrupted";
    report.error = error.message;
    throw error;
  } finally {
    try {
      await cleanupAll([
        async () => {
          if (!retrieval) return;
          try {
            await retrieval.cleanup();
          } finally {
            await retrieval.client.close();
          }
        },
        async () => {
          if (!stores) return;
          try {
            for (const id of created) await stores.cleanup(id);
          } finally {
            await stores.connection.close();
          }
        },
      ]);
      report.cleanupVerified = true;
    } catch (error) {
      report.status = "interrupted";
      report.cleanupVerified = false;
      throw error;
    } finally {
      try {
        await environment?.close();
      } finally {
        await save();
      }
    }
  }
  return report;
}

if (require.main === module) {
  const [input, output, mode] = process.argv.slice(2);
  assert.ok(
    !mode || mode === "--preprocessing-only",
    "Unknown measurement mode",
  );
  measure(
    path.resolve(input),
    path.resolve(output),
    {
      DOCUMENT_PARSER: "mineru",
      MINERU_BASE_URL: process.env.MINERU_BASE_URL,
      MINERU_TIER: "flash",
      MINERU_TIMEOUT_MS: 90000,
      IMAGE_ANALYSIS_MODE: "ocr",
      ...(process.env.XLS_EVIDENCE_PYTHON
        ? { XLS_EVIDENCE_PYTHON: process.env.XLS_EVIDENCE_PYTHON }
        : {}),
    },
    undefined,
    { preprocessingOnly: mode === "--preprocessing-only" },
  )
    .then((report) =>
      console.log(
        JSON.stringify({
          status: report.status,
          originals: report.cases.length,
          indexed: report.cases.filter((row) => row.chunks?.length).length,
          queries: report.cases
            .flatMap((row) => row.queries ?? [])
            .filter((row) => row?.items).length,
        }),
      ),
    )
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
module.exports = { measure, readFrozen };
