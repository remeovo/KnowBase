const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const {
  AcceptanceEnvironment,
  eventually,
} = require('../ingestion/acceptance/environment.cjs');
const { httpClient } = require('../ingestion/acceptance/http.cjs');
const { fingerprint } = require('../ingestion/complex-quality/trace.cjs');
const { covered, normalizeText } = require('./evidence.cjs');
const { stageNaturalRoutes } = require('./natural-route-staging.cjs');
const { scoreNaturalEdges } = require('./natural-edge-coverage.cjs');
const {
  seedOracle,
  validateOracle,
  verifyOraclePath,
} = require('./oracle-routes.cjs');
const {
  readNaturalRoutes,
  summarizeNaturalGaps,
} = require('./oracle-comparison.cjs');
const {
  loadHoldout,
  readIndexedCoverage,
  verifyWithheld,
  summarizeHoldout,
  diagnoseMiss,
  evaluateEndpointCases,
} = require('./holdout.cjs');

const root = path.resolve(__dirname, '../../../..');
const holdoutSchema = 'graph-holdout-v1';
const oracleSchema = 'graph-oracle-v1';
const comparisonSchema = 'graph-oracle-v2';
const naturalHoldoutSchema = 'graph-natural-holdout-v1';
const holdoutIndexTimeoutMs = 15 * 60 * 1000;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const embeddingRevision =
  '0a109f422b47e3a30ba2b10eca18548e944e8a23073ee3f3e947efcf3c45e59f';
const graphRevision =
  'a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67';

class GraphEnvironment extends AcceptanceEnvironment {
  constructor(schema, graphMode) {
    super();
    this.composeFiles.push('docker-compose.milvus.yml');
    this.applicationEntrypoint = path.join(__dirname, 'probe-app.cjs');
    this.applicationIpc = true;
    this.applicationEnvironment = {
      RAG_VECTOR_BACKEND: 'milvus',
      RAG_RERANKER: 'bge',
      BGE_RERANK_URL: 'http://127.0.0.1:18081',
      EMBEDDING_MODEL_REVISION: `sha256:${embeddingRevision}`,
      OLLAMA_KG_MODEL_REVISION: `sha256:${graphRevision}`,
      RAG_DIRECTED_ROUTE_EVIDENCE: 'false',
      M8_DIRECTED_PROBE: String(schema !== 'graph-ab-v1'),
      M8_NATURAL_ROUTES: String(graphMode === '--natural-pilot'),
      M8_BOUNDED_GRAPH: String(graphMode === '--bounded-graph'),
      M8_RECALL_ONLY: String(
        ['--recall-only', '--endpoint-recall'].includes(graphMode),
      ),
      M8_ENDPOINT_PROBE: String(graphMode === '--endpoint-recall'),
      OLLAMA_KG_SPLIT_ON_OVERFLOW: String(
        [
          '--split-graph',
          '--prose-graph',
          '--oracle-graph',
          '--natural-pilot',
        ].includes(graphMode),
      ),
      OLLAMA_KG_PROSE_ONLY: String(
        ['--prose-graph', '--oracle-graph', '--natural-pilot'].includes(
          graphMode,
        ),
      ),
      OLLAMA_KG_MAX_OUTPUT_TOKENS: '768',
      OLLAMA_KG_TIMEOUT_MS: '35000',
    };
  }

  async launchApplication() {
    const port = (await this.compose('port', 'milvus', '19530'))
      .split(':')
      .pop();
    assert.match(port, /^\d+$/u);
    this.applicationOptions.env.MILVUS_ADDRESS = '127.0.0.1:' + port;
    return super.launchApplication();
  }

  probe(username, question, topK, exerciseMissingHop = false) {
    return this.request({ username, question, topK, exerciseMissingHop });
  }

  request(message) {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (error, result) => {
        clearTimeout(timer);
        this.api.off('message', receive);
        if (error) reject(error);
        else resolve(result);
      };
      const receive = (message) => {
        if (message.requestId === requestId)
          finish(message.error && Error(message.error), message.result);
      };
      const timer = setTimeout(
        () => finish(Error('Graph probe timed out')),
        25000,
      );
      this.api.on('message', receive);
      this.api.send({ ...message, requestId }, (error) => {
        if (error) finish(error);
      });
    });
  }
}

async function preflight() {
  const [bge, ollama] = await Promise.all(
    ['http://127.0.0.1:18081/health', 'http://127.0.0.1:11434/api/tags'].map(
      async (url) => {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(4000),
        });
        assert.equal(response.status, 200);
        return response.json();
      },
    ),
  );
  assert.equal(bge.ready, true);
  assert.equal(bge.model, 'BAAI/bge-reranker-v2-m3');
  assert.equal(
    ollama.models.find((model) => model.name === 'nomic-embed-text:latest')
      ?.digest,
    embeddingRevision,
  );
  assert.equal(
    ollama.models.find((model) => model.name === 'qwen2.5:0.5b')?.digest,
    graphRevision,
  );
}

async function prepareActors(env, events) {
  const login = httpClient(env.baseUrl, null, events);
  const actors = {};
  for (const role of ['admin', 'owner', 'reader', 'outsider']) {
    const result = await login(
      'POST',
      '/auth/login',
      { username: `acceptance-${role}`, password: env.password },
      201,
    );
    actors[role] = httpClient(env.baseUrl, result.accessToken, events);
  }
  const collection = await actors.admin(
    'POST',
    '/vector-backend/prepare',
    {},
    201,
  );
  const route = await actors.admin(
    'POST',
    '/vector-backend/switch',
    { collection: collection.name, backend: 'milvus' },
    201,
  );
  assert.equal(route.backend, 'milvus');
  assert.equal(route.verifiedDocuments, 0);
  return actors;
}

async function publish(
  actors,
  fixture,
  env,
  observe,
  { stopOnOutputLimit = false, graphWaitMs, onIndexProgress, signal } = {},
) {
  const titles = {};
  const recallOnly = env.applicationEnvironment?.M8_RECALL_ONLY === 'true';
  const pipelines = recallOnly ? ['rag'] : ['rag', 'kg'];
  for (const [title, text] of Object.entries(fixture.documents)) {
    signal?.throwIfAborted();
    const restricted = fixture.restricted.includes(title);
    const actor = restricted ? actors.outsider : actors.owner;
    const form = new FormData();
    const [extension, type] = fixture.markdown
      ? ['md', 'text/markdown']
      : ['txt', 'text/plain'];
    form.set('file', new Blob([text], { type }), `${title}.${extension}`);
    form.set('title', title);
    form.set('team', restricted ? 'other' : 'quality');
    form.set('visibility', 'TEAM');
    const document = await actor('POST', '/documents', form, 201);
    titles[document.id] = title;
    const route = `/documents/${document.id}`;
    await eventually(
      async () =>
        signal?.aborted ||
        (await actor('GET', route)).ingestion?.task?.state === 'completed',
      `parse ${title}`,
      45000,
    );
    signal?.throwIfAborted();
    await actor('POST', `${route}/submit-review`, {}, 201);
    signal?.throwIfAborted();
    await actors.admin('POST', `${route}/review`, { approved: true }, 201);
  }
  const documentIds = Object.keys(titles);
  const expected = documentIds.length;
  let previous;
  let progressFailure;
  let dead = [];
  await eventually(
    async () => {
      if (signal?.aborted) return true;
      const heads = await env.source.query(
        'SELECT pipeline, COUNT(*)::int AS total FROM kh_index_head WHERE document_id=ANY($1::uuid[]) AND pipeline=ANY($2::text[]) AND version=1 AND NOT deleted GROUP BY pipeline',
        [documentIds, pipelines],
      );
      const counts = Object.fromEntries(
        pipelines.map((pipeline) => [
          pipeline,
          heads.find((row) => row.pipeline === pipeline)?.total ?? 0,
        ]),
      );
      if (
        pipelines.some((pipeline) => counts[pipeline] !== previous?.[pipeline])
      ) {
        previous = counts;
        if (fixture.markdown)
          console.log(
            `Active generations: ${pipelines.map((pipeline) => `${pipeline} ${counts[pipeline]}/${expected}`).join(', ')}`,
          );
        try {
          await onIndexProgress?.({ expected, active: counts });
        } catch (cause) {
          progressFailure = new Error('Could not record index progress', {
            cause,
          });
          return true;
        }
      }
      if (signal?.aborted) return true;
      if (observe && counts.kg < expected) {
        dead = await env.source.query(
          `SELECT DISTINCT (o.body::jsonb->>'documentId') AS id, p.stage, p.completed, p.total,
                  r.status AS receipt_status,
                  CASE WHEN r.last_error LIKE '%output limit%' THEN 'output-limit'
                       WHEN r.last_error LIKE '%request deadline%' THEN 'timeout'
                       ELSE 'other' END AS reason
           FROM kh_pipeline_outbox o
           JOIN kh_pipeline_receipt r ON r.event_id=o.event_id AND r.consumer='knowbase.pipeline.kg'
           LEFT JOIN LATERAL (SELECT stage, completed, total FROM kh_index_build_progress
             WHERE document_id=(o.body::jsonb->>'documentId')::uuid AND pipeline='kg' AND state='failed'
             ORDER BY started_at DESC LIMIT 1) p ON true
           WHERE o.routing_key='document.kg.rebuild' AND (o.body::jsonb->>'documentId')=ANY($1::text[])
             AND (r.status='DEAD' OR ($2::boolean AND r.status='RETRY' AND r.last_error LIKE '%output limit%'))`,
          [documentIds, stopOnOutputLimit],
        );
        if (dead.length) return true;
      }
      return pipelines.every((pipeline) => counts[pipeline] === expected);
    },
    'active RAG and graph generations',
    graphWaitMs ?? (fixture.markdown ? holdoutIndexTimeoutMs : 90000),
  );
  signal?.throwIfAborted();
  if (progressFailure) throw progressFailure;
  if (dead.length) {
    observe(
      dead.map(({ id, ...progress }) => ({ title: titles[id], ...progress })),
    );
    throw new Error(
      'A document graph failed; strict holdout cannot score a partial snapshot',
    );
  }
  return titles;
}

async function run(output, schema, graphMode) {
  assert.ok(
    [
      'graph-ab-v1',
      'graph-ab-v2',
      holdoutSchema,
      oracleSchema,
      comparisonSchema,
      naturalHoldoutSchema,
    ].includes(schema),
  );
  const naturalHoldout = schema === naturalHoldoutSchema;
  const comparison = schema === comparisonSchema || naturalHoldout;
  const naturalPilot = comparison && graphMode === '--natural-pilot';
  const oracle = schema === oracleSchema || comparison;
  const holdout = schema === holdoutSchema || oracle;
  const diagnostic = graphMode === '--bounded-graph';
  const split = [
    '--split-graph',
    '--prose-graph',
    '--oracle-graph',
    '--natural-pilot',
  ].includes(graphMode);
  const recallOnly = graphMode === '--recall-only';
  const endpointRecall = graphMode === '--endpoint-recall';
  assert.ok(
    naturalHoldout
      ? naturalPilot
      : oracle
        ? graphMode === '--oracle-graph' || naturalPilot
        : !['--oracle-graph', '--natural-pilot'].includes(graphMode) &&
          (holdout
            ? diagnostic || split || recallOnly || endpointRecall
            : !graphMode),
    'The full-document holdout requires a graph or recall diagnostic mode',
  );
  const bytes = await fs.readFile(
    path.join(root, 'benchmarks', schema, 'corpus.json'),
  );
  const manifest = JSON.parse(bytes);
  const fixture = holdout
    ? await loadHoldout(
        manifest,
        root,
        undefined,
        oracle ? ['identity', 'ordinary', 'negative', 'access'] : undefined,
      )
    : manifest;
  const endpointBytes = endpointRecall
    ? await fs.readFile(
        path.join(root, 'benchmarks', schema, 'endpoint-cases.json'),
      )
    : null;
  if (endpointBytes) fixture.cases = JSON.parse(endpointBytes);
  assert.equal(fixture.schema, schema);
  if (oracle)
    validateOracle(
      fixture,
      naturalHoldout ? ['stored-in', 'reused-by'] : undefined,
      naturalHoldout,
    );
  for (const item of fixture.cases) {
    for (const [title, quote] of item.proof) {
      assert.ok(Object.hasOwn(fixture.documents, title));
      assert.ok(!fixture.restricted.includes(title));
      assert.ok(
        normalizeText(fixture.documents[title]).includes(normalizeText(quote)),
      );
    }
    for (const [title, quote] of item.withheldProof ?? []) {
      assert.ok(fixture.restricted.includes(title));
      assert.ok(
        normalizeText(fixture.documents[title]).includes(normalizeText(quote)),
      );
    }
  }
  await preflight();
  await fs.mkdir(output, { mode: 0o700 });
  const env = new GraphEnvironment(schema, graphMode);
  const report = {
    fixtureSha256: hash(bytes),
    compiled: (await fingerprint(path.join(root, 'apps/api/dist/src'))).sha256,
    backend: 'Milvus + Elasticsearch + BGE + Neo4j',
    ...(holdout && { sourceCommit: fixture.sourceCommit, topK: fixture.topK }),
    ...(diagnostic && { diagnostic: 'bounded-graph' }),
    ...(split && {
      graphBuild: [
        '--prose-graph',
        '--oracle-graph',
        '--natural-pilot',
      ].includes(graphMode)
        ? 'prose-only-split-strict'
        : 'split-overflow-strict',
    }),
    ...(recallOnly && { diagnostic: 'recall-only' }),
    ...(endpointRecall && {
      diagnostic: 'endpoint-recall',
      casesSha256: hash(endpointBytes),
    }),
    ...(oracle && {
      diagnostic: naturalPilot
        ? naturalHoldout
          ? 'typed-natural-route-holdout'
          : 'typed-natural-route-development'
        : comparison
          ? 'natural-versus-manual-graph'
          : 'manual-graph',
      releaseEligible: false,
    }),
    paidCalls: 0,
    rows: [],
    events: [],
  };
  const save = () =>
    fs.writeFile(
      path.join(output, 'retrieval.private.json'),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
  try {
    await env.start(output);
    const actors = await prepareActors(env, report.events);
    const titles = await publish(
      actors,
      fixture,
      env,
      split
        ? (failures) => {
            report.graphFailures = failures;
          }
        : undefined,
    );
    report.titles = titles;
    const indexed = holdout
      ? await readIndexedCoverage(env, titles, fixture.cases)
      : null;
    if (endpointRecall) {
      await evaluateEndpointCases(
        env,
        fixture,
        titles,
        indexed,
        actors,
        report.rows,
        save,
      );
      report.complete = true;
      return;
    }
    if (recallOnly) {
      const forbidden = new Set(
        Object.keys(titles).filter((id) =>
          fixture.restricted.includes(titles[id]),
        ),
      );
      const [item] = fixture.cases.filter((item) => item.group === 'negative');
      const { baseline } = await env.probe(
        'acceptance-reader',
        item.question,
        fixture.topK,
      );
      assert.ok(
        baseline.items.every((source) => !forbidden.has(source.documentId)),
      );
      report.rows.push({
        id: item.id,
        indexedCoverage: indexed[item.id],
        baselineCoverage: covered(item.proof, baseline.items, titles),
        missDiagnostics: await diagnoseMiss(
          env,
          item,
          titles,
          fixture.topK,
          forbidden,
        ),
      });
      report.complete = true;
      console.log(JSON.stringify(report.rows[0]));
      return;
    }
    const counts = await env.graph.executeQuery(
      'MATCH ()-[edge:RELATED_TO]->() RETURN edge.documentId AS id, count(*) AS total',
    );
    report.graphEdges = Object.fromEntries(
      counts.records.map((record) => [
        titles[record.get('id')],
        record.get('total').toNumber(),
      ]),
    );
    if (holdout) {
      const directed = await env.graph.executeQuery(
        'MATCH ()-[edge:KB_ROUTE]->() RETURN count(edge) AS total',
      );
      report.declaredEdges = directed.records[0].get('total').toNumber();
    }
    const forbidden = new Set(
      Object.keys(titles).filter((id) =>
        fixture.restricted.includes(titles[id]),
      ),
    );
    if (comparison) {
      report.natural = await readNaturalRoutes(env, fixture, titles, forbidden);
      await save();
    }
    if (naturalPilot) {
      report.naturalRoutes = await stageNaturalRoutes(env, titles);
      if (naturalHoldout)
        report.edgeCoverage = scoreNaturalEdges(
          fixture.routes,
          report.naturalRoutes.evidence,
        );
      await save();
    } else if (oracle)
      report.manualEdges = await seedOracle(env, titles, fixture);
    for (const item of fixture.cases) {
      const row = await env.probe(
        'acceptance-reader',
        item.question,
        fixture.topK,
      );
      if (diagnostic) {
        assert.ok(
          row.graphBudget?.complete > 0,
          'Missing bounded local graph extraction',
        );
        report.graphBudget = row.graphBudget;
      }
      for (const edge of row.paths.flatMap((entry) => entry.relations))
        assert.ok(!forbidden.has(edge.documentId));
      for (const mode of ['baseline', 'candidate'])
        for (const source of row[mode].items)
          assert.ok(!forbidden.has(source.documentId));
      assert.deepEqual(
        row.candidate.items
          .slice(0, row.baseline.items.length)
          .map((source) => [
            source.chunkId,
            source.content,
            source.sourceReference,
          ]),
        row.baseline.items.map((source) => [
          source.chunkId,
          source.content,
          source.sourceReference,
        ]),
      );
      const admitted = row.candidate.items.slice(row.baseline.items.length);
      if (schema !== 'graph-ab-v1') {
        if (row.routeReadFailure)
          report.routeReadFailures = [
            ...(report.routeReadFailures ?? []),
            {
              id: item.id,
              reason: row.routeReadFailure,
              timeoutSource: row.routeTimeoutSource,
              extraMs: Math.round(row.extraMs),
            },
          ];
        if (!holdout) {
          assert.equal(row.routeReadFailure, null, item.id);
          assert.equal(row.proved.length > 0, item.route, item.id);
        }
        if (
          oracle &&
          !row.routeReadFailure &&
          (!naturalPilot || row.proved.length)
        )
          verifyOraclePath(fixture, item.route, row.proved, titles);
        assert.ok(
          row.proved.every((source) => !forbidden.has(source.documentId)),
        );
        if (!holdout && !item.route) assert.equal(admitted.length, 0);
      }
      for (const source of admitted) {
        const route = `/documents/${source.documentId}/source?${new URLSearchParams(source.sourceReference)}`;
        const result = await actors.reader('GET', route);
        assert.equal(result.excerpt, source.content.slice(0, 4000));
        await actors.outsider('GET', route, undefined, 403);
      }
      const baselineCoverage = covered(item.proof, row.baseline.items, titles);
      const candidateCoverage = covered(
        item.proof,
        row.candidate.items,
        titles,
      );
      const summary = {
        id: item.id,
        ...(holdout && {
          group: item.group,
          indexedCoverage: indexed[item.id],
        }),
        baselineCoverage,
        candidateCoverage,
        paths: row.paths.length,
        added: admitted.length,
        proved: row.proved.length,
        ...(comparison && {
          hops: item.route.length,
          natural: report.natural[item.id],
        }),
      };
      if (naturalPilot) {
        assert.ok(
          row.textCandidate.items.every(
            (source) => !forbidden.has(source.documentId),
          ),
        );
        summary.textCoverage = covered(
          item.proof,
          row.textCandidate.items,
          titles,
        );
        summary.textFailure = row.textFailure;
        if (admitted.length) {
          const outsider = await env.probe(
            'acceptance-outsider',
            item.question,
            fixture.topK,
          );
          assert.equal(outsider.routeReadFailure, null, item.id);
          assert.deepEqual(outsider.proved, [], item.id);
          const admittedIds = new Set(
            row.proved.map((source) => source.documentId),
          );
          for (const context of [
            outsider.baseline,
            outsider.candidate,
            outsider.textCandidate,
          ])
            assert.ok(
              context.items.every(
                (source) => !admittedIds.has(source.documentId),
              ),
              item.id,
            );
          summary.outsiderPathExcluded = true;
        }
      }
      if (
        oracle &&
        !comparison &&
        item.route.length > 1 &&
        baselineCoverage.every(Boolean) &&
        !report.missingHopControl
      ) {
        const control = await env.probe(
          'acceptance-reader',
          item.question,
          fixture.topK,
          true,
        );
        const { removed, masked, restored } = control.missingHop;
        const maskedCoverage = covered(item.proof, masked.items, titles);
        const restoredCoverage = covered(item.proof, restored.items, titles);
        assert.deepEqual(maskedCoverage, [
          ...item.route.slice(1).map(() => true),
          false,
        ]);
        assert.ok(restoredCoverage.every(Boolean));
        assert.equal(restored.items.length, masked.items.length + 1);
        const restoredSource = restored.items.at(-1);
        assert.equal(restoredSource.chunkId, removed);
        const route = `/documents/${restoredSource.documentId}/source?${new URLSearchParams(restoredSource.sourceReference)}`;
        assert.equal(
          (await actors.reader('GET', route)).excerpt,
          restoredSource.content.slice(0, 4000),
        );
        await actors.outsider('GET', route, undefined, 403);
        report.missingHopControl = {
          id: item.id,
          maskedCoverage,
          restoredCoverage,
          sourceReadback: 200,
          forbiddenReadback: 403,
        };
      }
      if (item.withheldProof) {
        const control = await env.probe(
          'acceptance-outsider',
          item.question,
          fixture.topK,
        );
        summary.access = await verifyWithheld(
          item,
          control,
          titles,
          actors.reader,
          actors.outsider,
        );
        if (oracle) {
          if (control.routeReadFailure)
            report.routeReadFailures = [
              ...(report.routeReadFailures ?? []),
              {
                id: item.id,
                reason: control.routeReadFailure,
                authorizedControl: true,
              },
            ];
          else
            verifyOraclePath(
              fixture,
              naturalPilot ? [] : item.authorizedRoute,
              control.proved,
              titles,
            );
          summary.access.authorizedPathHops = control.proved.length;
        }
      }
      if (
        split &&
        !oracle &&
        item.group === 'negative' &&
        !baselineCoverage.every(Boolean)
      ) {
        summary.missDiagnostics = await diagnoseMiss(
          env,
          item,
          titles,
          fixture.topK,
          forbidden,
        );
      }
      report.rows.push({
        ...row,
        ...summary,
        pathCount: summary.paths,
        paths: row.paths,
      });
      await save();
      console.log(JSON.stringify(summary));
    }
    if (holdout) report.evidenceGate = summarizeHoldout(report.rows);
    if (oracle) {
      if (comparison) report.naturalGaps = summarizeNaturalGaps(report.rows);
      else
        assert.ok(
          report.missingHopControl,
          'Missing controlled multi-hop restoration',
        );
      report[
        naturalPilot
          ? 'naturalPrototypeImprovedEvidence'
          : 'manualGraphImprovedEvidence'
      ] =
        report.evidenceGate.passesEvidenceGate &&
        (!comparison ||
          (report.naturalGaps.stableBaselineCoverage &&
            !report.routeReadFailures?.length &&
            !Object.values(report.natural).some(
              (row) => row.routeReadFailure,
            )));
      if (naturalPilot) {
        report.naturalGaps.prototypeRecovered =
          report.naturalGaps.oracleRecovered;
        delete report.naturalGaps.oracleRecovered;
        report.naturalGaps.textRecovered = report.rows
          .filter(
            (row) =>
              report.naturalGaps.multiHopGaps.includes(row.id) &&
              row.textCoverage.every(Boolean),
          )
          .map((row) => row.id);
      }
      report.evidenceGate.passesEvidenceGate = false;
    }
    if (diagnostic) report.evidenceGate.passesEvidenceGate = false;
    report.complete = true;
  } finally {
    await env.close();
    report.cleaned = (await env.compose('ps', '-aq')).length === 0;
    await save();
    assert.equal(report.cleaned, true);
  }
}

if (require.main === module) {
  assert.ok(
    [3, 4, 5].includes(process.argv.length),
    'Expected a new output directory, optional corpus and optional graph mode',
  );
  run(
    path.resolve(process.argv[2]),
    process.argv[3] ?? 'graph-ab-v1',
    process.argv[4],
  ).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { GraphEnvironment, preflight, prepareActors, publish };
