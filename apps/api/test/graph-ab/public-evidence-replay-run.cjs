const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { ConfigService } = require("@nestjs/config");
const { load } = require("../../../../tools/modernization/shadow-runtime.cjs");
const { fingerprint } = require("../ingestion/complex-quality/trace.cjs");
const {
  readFullPublicManifest,
  loadPublicWorkflows,
} = require("./public-workflow-screen.cjs");
const { compareEvidence } = require("./public-evidence-replay.cjs");
const { createBridgeIndex } = require("./public-bridge-candidates.cjs");

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = async (file) => JSON.parse(await fs.readFile(file));

async function run(previousDir, output, option) {
  assert.ok(option === undefined || option === "--text-navigation");
  const previous = await readJson(
    path.join(previousDir, "screen.private.json"),
  );
  const windowBytes = await fs.readFile(
    path.join(previousDir, "evidence-windows.private.json"),
  );
  const replay = JSON.parse(windowBytes);
  const versions = await Promise.all(
    [1, 2, 3].map((version) =>
      fs.readFile(
        path.resolve(
          __dirname,
          `../../../../benchmarks/graph-public-workflows-v${version}/corpus.json`,
        ),
      ),
    ),
  );
  const manifest = readFullPublicManifest(...versions);
  const compiled = await fingerprint(path.resolve(__dirname, "../../dist/src"));
  assert.match(previous.compiled, /^[a-f0-9]{64}$/u);
  assert.ok(previous.complete && previous.cleaned && previous.activeKg === 0);
  assert.equal(previous.schema, manifest.schema);
  assert.equal(previous.sourceCommit, manifest.sourceCommit);
  assert.equal(previous.fixtureSha256, hash(versions[2]));
  assert.equal(previous.topK, manifest.topK * 2);
  assert.equal(previous.textControl, "two-endpoints-two-replacements-v1");
  assert.equal(replay.length, 2);
  const fixture = await loadPublicWorkflows(manifest);
  const { markdownBlocks } = load("ingestion/markdown-blocks.js");
  const { MarkdownParser } = load(
    "documents/parsing/parsers/markdown.parser.js",
  );
  const { MarkdownChunkerService } = load(
    "pipeline/chunk/markdown-chunker.service.js",
  );
  const { routeEndpoints } = load("graph/directed-route-evidence.service.js");
  const { AnswerPromptService } = load("answer/answer-prompt.service.js");
  const { ANSWER_PROMPT_MAX_BYTES } = load("answer/answer-budget.js");
  const parser = new MarkdownParser();
  const chunker = new MarkdownChunkerService(
    new ConfigService({ RAG_CHUNK_SIZE: "1000", RAG_CHUNK_OVERLAP: "150" }),
  );
  const prompt = new AnswerPromptService();
  const pages = await Promise.all(
    Object.entries(fixture.documents).map(async ([title, text]) => {
      const { markdown } = await parser.parse(
        Buffer.from(text),
        `${title}.md`,
        {},
      );
      const chunks = await chunker.splitStructured(markdown);
      return {
        title,
        url: `/${manifest.documents[title].path.replace(/\.md$/u, "")}/`,
        chunks: chunks.map(({ content, headingPath }, chunkIndex) => ({
          title,
          content,
          headingPath,
          chunkIndex,
        })),
      };
    }),
  );
  assert.equal(
    pages.reduce((count, page) => count + page.chunks.length, 0),
    previous.indexedChunks,
  );
  const visible = pages.filter(
    (page) => !fixture.restricted.includes(page.title),
  );
  const bridgeIndex = option && createBridgeIndex(visible, markdownBlocks);
  const relationCases = fixture.cases.filter(({ group }) =>
    ["identity", "temporal"].includes(group),
  );
  const fits = (question, sources) =>
    Buffer.byteLength(
      prompt.repair(
        prompt.build(
          question,
          sources.map((source) => ({
            ...source,
            documentId: source.title,
            sources: ["keyword"],
          })),
        ),
      ),
    ) <= ANSWER_PROMPT_MAX_BYTES;
  const passes = replay.map((rows, pass) => {
    assert.deepEqual(
      rows.map(({ id }) => id),
      relationCases.map(({ id }) => id),
    );
    const windows = rows.map(({ id, baseline }) => {
      const observed = previous.passes[pass].find((row) => row.id === id);
      assert.equal(observed.control.items, baseline.length, id);
      return { id, baseline, expected: observed.baselineCoverage };
    });
    return compareEvidence({
      cases: relationCases,
      windows,
      pages: visible,
      markdownBlocks,
      routeEndpoints,
      fits,
      bridgeIndex,
    });
  });
  const report = {
    diagnostic: option
      ? "offline-frozen-window-lexical-vs-bridge-navigation"
      : "offline-frozen-window-links-vs-typed-facts",
    releaseEligible: false,
    paidCalls: 0,
    baselineBuild: previous.compiled,
    replayBuild: compiled.sha256,
    windowSha256: hash(windowBytes),
    passes,
  };
  await fs.writeFile(output, JSON.stringify(report, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
  console.log(
    JSON.stringify({
      facts: passes[0].facts.length,
      samePasses: JSON.stringify(passes[0]) === JSON.stringify(passes[1]),
      report: output,
    }),
  );
}

if (require.main === module) {
  assert.ok(
    [4, 5].includes(process.argv.length),
    "Expected prior output directory, new report path and optional --text-navigation",
  );
  run(...process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
