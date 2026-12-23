const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { mkdir, mkdtemp, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { LifecycleEnvironment } = require("../access-lifecycle/environment.cjs");
const {
  fixture,
  upload,
  publish,
  remove,
} = require("../access-lifecycle/fixtures.cjs");
const { root } = require("../ingestion/complex-quality/trace.cjs");
const {
  readAnswer,
  reachedRecall,
  reachedGeneration,
} = require("./repair-observation.cjs");
const { verifyRankingRepair } = require("./ranking-repair.cjs");
const cases = require("../../../../benchmarks/knowbase-feedback-v1/cases.json");

const env = new LifecycleEnvironment();
const ctx = { env, actors: {} };
const results = [];
const expected = ["D01", "D02", "D03"];
let output;

before(
  async () => {
    const directory = path.join(root, "reports/feedback-experiment");
    await mkdir(directory, { recursive: true });
    output = await mkdtemp(path.join(directory, "repair-"));
    await env.start(output);
    for (const role of ["admin", "owner", "reader"])
      ctx.actors[role] = await env.login(role);
  },
  { timeout: 180000 },
);

after(
  async () => {
    let stats;
    try {
      if (env.api?.connected) {
        stats = await env.command("stats");
        assert.equal(stats.outboundFetches, 0);
      }
    } finally {
      await env.close();
      if (output) {
        const isolatedServicesRemoved =
          (await env.compose("ps", "-aq")).length === 0;
        await writeFile(
          path.join(output, "report.json"),
          JSON.stringify(
            {
              schema: "knowbase-feedback-repair-v1",
              scope:
                "Isolated HTTP and real indexes; deterministic model adapters",
              semanticBackend:
                process.env.LIFECYCLE_VECTOR_BACKEND === "milvus"
                  ? "Milvus"
                  : "Elasticsearch",
              outboundFetches: stats?.outboundFetches ?? null,
              isolatedServicesRemoved,
              complete:
                results.length === expected.length &&
                stats?.outboundFetches === 0 &&
                isolatedServicesRemoved,
              expectedCases: expected,
              results,
            },
            null,
            2,
          ) + "\n",
        );
        console.log("Feedback repair report:", output);
        assert.ok(isolatedServicesRemoved);
      }
    }
  },
  { timeout: 120000 },
);

for (const id of expected.slice(0, 2)) {
  test(
    `${id} rechecks a revised source using the original question`,
    { timeout: 90000 },
    async () => {
      const scenario = cases.find((item) => item.id === id);
      const input = fixture(`feedback-${id.toLowerCase()}`);
      const corrected = `${input.text}\n\n${scenario.repair.quote}`;
      const originalText =
        id === "D02" ? corrected : `${input.text}\n\n${scenario.trace.indexed}`;
      const uploaded = await upload(ctx, { ...input, text: originalText });
      const route = `/documents/${uploaded.id}`;
      if (id === "D02") {
        // Simulate a parser omission while preserving the correct original file.
        await ctx.actors.owner("PUT", `${route}/content`, {
          markdown: `${input.text}\n\n${scenario.trace.indexed}`,
        });
      }
      let document = await publish(ctx, uploaded);
      const original = await ctx.actors.reader(
        "GET",
        `/storage/object?key=${encodeURIComponent(document.storageKey)}`,
      );
      assert.equal(original.toString(), originalText);
      const initial = await readAnswer(ctx, scenario.question, document);
      assert.ok(initial.source.excerpt.includes(scenario.trace.indexed));
      assert.ok(!initial.source.excerpt.includes(scenario.repair.quote));
      assert.ok(
        initial.trace.selected.every(
          (item) => !item.content.includes(scenario.repair.quote),
        ),
      );

      await ctx.actors.owner("PUT", `${route}/content`, {
        markdown: corrected,
      });
      document = await publish(ctx, document);
      const repaired = await readAnswer(ctx, scenario.question, document);
      assert.ok(repaired.source.excerpt.includes(scenario.repair.quote));
      assert.ok(!repaired.source.excerpt.includes(scenario.trace.indexed));
      assert.ok(reachedRecall(repaired.trace, document, scenario.repair.quote));
      assert.ok(
        reachedGeneration(repaired.trace, document, scenario.repair.quote),
      );

      await ctx.actors.reader("GET", initial.sourceUrl, undefined, 409);
      await ctx.actors.owner("PATCH", route, { visibility: "PRIVATE" });
      await ctx.actors.reader("GET", repaired.sourceUrl, undefined, 403);
      const stale = await ctx.actors.reader(
        "POST",
        "/search/hybrid",
        { query: scenario.question, topK: 5 },
        201,
      );
      assert.deepEqual(stale.items, []);
      await remove(ctx, document);
      await ctx.actors.reader("GET", repaired.sourceUrl, undefined, 404);
      results.push({
        caseId: id,
        originalQuestion: scenario.question,
        topK: 5,
        before: initial.evidence,
        after: repaired.evidence,
        correctionReachedRecallAndModel: true,
        oldVersion: 409,
        revoked: 403,
        deleted: 404,
      });
    },
  );
}

test(
  "D03 rechecks a source that was recalled but ranked out",
  { timeout: 90000 },
  async () => {
    results.push(
      await verifyRankingRepair(
        ctx,
        cases.find((item) => item.id === "D03"),
      ),
    );
  },
);
