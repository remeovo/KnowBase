const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { readFrozen } = require("./measure.cjs");
const { retrievalRuntime } = require("./retrieval.cjs");
const {
  isolatedEnvironment,
} = require("../complex-quality/delivery-environment.cjs");

const profiles = {
  nomic: { model: "nomic-embed-text:latest", dimensions: 768 },
  qwen: {
    model: "qwen3-embedding:0.6b",
    dimensions: 1024,
    queryPrefix:
      "Instruct: Given a question, retrieve passages that answer the question.\nQuery: ",
  },
};

async function readArchive(file, manifestSha256) {
  const bytes = await fs.readFile(file);
  const run = JSON.parse(bytes);
  assert.equal(run.status, "collected");
  assert.equal(run.cleanupVerified, true);
  assert.equal(run.manifestSha256, manifestSha256);
  assert.ok(run.cases.every((row) => !row.failure && row.chunks.length));
  return { run, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function measureProfile(environment, name, chunksByCase, cases) {
  const profile = profiles[name];
  assert.ok(profile);
  const registry = await fetch("http://127.0.0.1:11434/api/tags", {
    signal: AbortSignal.timeout(5000),
  });
  assert.ok(registry.ok);
  const { models } = await registry.json();
  const revision = models.find((entry) => entry.name === profile.model)?.digest;
  assert.match(revision ?? "", /^[a-f0-9]{64}$/u);
  assert.ok(process.env.BGE_RERANK_URL);
  const runtime = retrievalRuntime(
    environment.ports.elasticsearch,
    revision,
    process.env.BGE_RERANK_URL,
    { ...profile, trace: true },
  );
  const rows = [];
  try {
    for (const sample of cases) {
      const chunks = chunksByCase.get(sample.id);
      await runtime.indexChunks(
        {
          id: randomUUID(),
          generation: randomUUID(),
          contentId: randomUUID(),
          caseId: sample.id,
          title: path.parse(sample.file).name,
          version: 1,
          category: null,
          team: null,
          tags: [],
        },
        chunks,
      );
    }
    for (const sample of cases) {
      const queries = [];
      for (const [index, check] of sample.checks.entries()) {
        const started = performance.now();
        const result = await runtime.search(check.question, 8);
        assert.equal(result.rerank?.path, "bge");
        queries.push({
          position: index + 1,
          question: check.question,
          ...result,
          elapsedMs: Math.round(performance.now() - started),
        });
      }
      rows.push({
        id: sample.id,
        format: sample.format,
        split: sample.split,
        queries,
      });
      console.log(name, sample.id);
    }
  } finally {
    try {
      await runtime.cleanup();
      await runtime.client.indices.delete({
        index: "format_chunks",
        ignore_unavailable: true,
      });
    } finally {
      await runtime.client.close();
    }
  }
  return { profile, revision, rows };
}

async function main() {
  const [reference, excelArchive, imageArchive, output, ...requested] =
    process.argv.slice(2);
  const { cases, identity } = await readFrozen(reference);
  const runs = await Promise.all(
    [excelArchive, imageArchive].map((file) =>
      readArchive(file, identity.manifestSha256),
    ),
  );
  for (const { run } of runs)
    assert.deepEqual(
      run.cases.map((row) => row.id),
      cases.map((sample) => sample.id),
    );
  const chunks = new Map(
    cases.map((sample, i) => [
      sample.id,
      runs[sample.format === "image" ? 1 : 0].run.cases[i].chunks,
    ]),
  );
  const names = requested.length ? requested : Object.keys(profiles);
  assert.ok(
    new Set(names).size === names.length &&
      names.every((name) => Object.hasOwn(profiles, name)),
  );
  await fs.mkdir(output, { mode: 0o700 });
  const results = {
    schema: "cross-language-recall-v1",
    ...identity,
    topK: 8,
    excelArchiveSha256: runs[0].sha256,
    imageArchiveSha256: runs[1].sha256,
    chunks: [...chunks.values()].reduce((n, batch) => n + batch.length, 0),
    variants: {},
  };
  const environment = await isolatedEnvironment();
  try {
    for (const name of names) {
      results.variants[name] = await measureProfile(
        environment,
        name,
        chunks,
        cases,
      );
      await fs.writeFile(
        path.join(output, "comparison.private.json"),
        JSON.stringify(results, null, 2) + "\n",
        { mode: 0o600 },
      );
    }
  } finally {
    await environment.close();
  }
  results.cleanupVerified = true;
  await fs.writeFile(
    path.join(output, "comparison.private.json"),
    JSON.stringify(results, null, 2) + "\n",
    { mode: 0o600 },
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
