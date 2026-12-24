const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { eventually } = require('../ingestion/acceptance/environment.cjs');
const {
  GraphEnvironment,
  preflight,
  prepareActors,
  publish,
} = require('./retrieve.cjs');
const { loadFrozenDocuments } = require('./holdout.cjs');
const { scoreCacheIdentity } = require('./cache-identity-score.cjs');
const fixture = require('../../../../benchmarks/graph-cache-identity-v1/corpus.json');

async function run(output) {
  const root = path.resolve(__dirname, '../../../..');
  const documents = await loadFrozenDocuments(fixture, root);
  documents['same-text-control'] = documents['ingestion-history'];
  await preflight();
  await fs.mkdir(output, { mode: 0o700 });
  const env = new GraphEnvironment('graph-ab-v1', '--prose-graph');
  env.applicationEnvironment.M8_CACHE_IDENTITY_PROBE = 'true';
  const report = {
    sourceCommit: fixture.sourceCommit,
    paidCalls: 0,
    diagnostic: 'cache-identity',
    events: [],
  };
  try {
    await env.start(output);
    const actors = await prepareActors(env, report.events);
    const titles = await publish(
      actors,
      { documents, restricted: [], markdown: true },
      env,
      (failures) => {
        report.graphFailures = failures;
      },
    );
    const observations = await env.request({ cacheSnapshot: true });
    const manifests = await env.db
      .collection('ingestion_chunks')
      .find(
        {
          documentId: { $in: Object.keys(titles) },
          index: -1,
          expiresAt: { $gt: new Date() },
        },
        { projection: { documentId: 1, key: 1, count: 1 } },
      )
      .toArray();
    report.summary = scoreCacheIdentity(titles, observations, manifests);
    const [documentId] = Object.keys(titles);
    const readHeads = () =>
      env.source.query(
        `SELECT pipeline, generation FROM kh_index_head
       WHERE document_id=$1 AND pipeline IN ('rag', 'kg') AND version=1 AND NOT deleted`,
        [documentId],
      );
    const previousHeads = new Map(
      (await readHeads()).map((head) => [head.pipeline, head.generation]),
    );
    assert.equal(previousHeads.size, 2);
    await actors.admin(
      'POST',
      `/documents/${documentId}/rebuild-indexes`,
      {},
      202,
    );
    await eventually(
      async () => {
        const heads = await readHeads();
        return (
          heads.length === 2 &&
          heads.every(
            (head) => head.generation !== previousHeads.get(head.pipeline),
          )
        );
      },
      'both warmed RAG/KG generations',
      120000,
    );
    const allReads = await env.request({ cacheSnapshot: true });
    const rebuilt = scoreCacheIdentity(
      { [documentId]: titles[documentId] },
      allReads.slice(observations.length),
      manifests,
    );
    assert.deepEqual(rebuilt.rows[0].cacheReads, { rag: ['hit'], kg: ['hit'] });
    scoreCacheIdentity(titles, allReads, manifests);
    report.warmRebuild = rebuilt.rows[0];
    report.complete = true;
  } finally {
    await env.close();
    report.cleaned = (await env.compose('ps', '-aq')).length === 0;
    await fs.writeFile(
      path.join(output, 'cache-identity.private.json'),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
    assert.equal(report.cleaned, true);
  }
  console.log(
    JSON.stringify(
      { ...report.summary, warmRebuild: report.warmRebuild },
      null,
      2,
    ),
  );
}

assert.equal(process.argv.length, 3, 'Expected a new output directory');
run(path.resolve(process.argv[2])).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
