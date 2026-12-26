const assert = require('node:assert/strict');
const { before, after, beforeEach, test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { isDeepStrictEqual } = require('node:util');
const { ValidationPipe } = require('@nestjs/common');
const { ConfigService } = require('@nestjs/config');
const { Reflector } = require('@nestjs/core');
const { JwtService } = require('@nestjs/jwt');
const { Test } = require('@nestjs/testing');
const neo4j = require('neo4j-driver');
const { DeliveryTestEnvironment } = require('../delivery/environment.cjs');
const { load } = require('../delivery/runtime.cjs');
const { latency } = require('../graph-ab/declared-route-pilot.cjs');
const { measureFixedArrival } = require('./fixed-arrival.cjs');
const {
  captureNeighborhood,
  profileNeighborhood,
} = require('./declared-neighborhood-plan.cjs');
const {
  measureInChild,
  readGraphResponse,
} = require('./fixed-arrival-process.cjs');
const { IndexGenerationStore } = load('indexing/index-generation.store.js');
const { GenerationRetentionStore } = load(
  'indexing/generation-retention.store.js',
);
const { IndexBuildService } = load('indexing/index-build.service.js');
const { IndexBuildProgressStore } = load(
  'indexing/index-build-progress.store.js',
);
const { VectorIndexService } = load(
  'pipeline/vector-index/vector-index.service.js',
);
const { GraphIndexService } = load('pipeline/kg/graph-index.service.js');
const { KgPipelineService } = load('pipeline/kg/kg-pipeline.service.js');
const { GraphExtractionService } = load(
  'pipeline/kg/graph-extraction.service.js',
);
const { GraphExtractionParseError, GraphExtractionTimeoutError } = load(
  'pipeline/kg/graph-extractor.types.js',
);
const { DocumentRevisionService } = load(
  'documents/document-revision.service.js',
);
const { DocumentPublishService } = load(
  'documents/document-publish.service.js',
);
const { DocumentWorkflowService } = load(
  'documents/document-workflow.service.js',
);
const { DocumentPipelinePublisher } = load(
  'documents/document-pipeline.publisher.js',
);
const { DocumentDeletionService } = load(
  'documents/document-deletion.service.js',
);
const { DocumentAccessService } = load(
  'authorization/document-access.service.js',
);
const { Document } = load('documents/entities/document.entity.js');
const { AuthGuard } = load('common/auth/auth.guard.js');
const { DocumentQueryService } = load('documents/document-query.service.js');
const { DirectedRouteEvidenceService } = load(
  'graph/directed-route-evidence.service.js',
);
const { GraphRouteLookupService } = load('graph/graph-route-lookup.service.js');
const { GraphDiscoveryService } = load('graph/graph-discovery.service.js');
const { GraphOperationTelemetry } = load('graph/graph-operation-telemetry.js');
const { KnowledgeGraphController } = load(
  'graph/knowledge-graph.controller.js',
);
const { KnowledgeGraphQueryService } = load(
  'graph/knowledge-graph-query.service.js',
);
const { SourceController } = load('rag/source.controller.js');
const { SourceQueryService } = load('rag/source-query.service.js');

const env = new DeliveryTestEnvironment();
env.composeFiles.push('docker-compose.index-test.yml');
if (process.env.INDEX_TEST_STARTUP_SECONDS) {
  const seconds = Number(process.env.INDEX_TEST_STARTUP_SECONDS);
  assert.ok(Number.isInteger(seconds) && seconds >= 90 && seconds <= 300);
  env.startupWaitSeconds = seconds;
}
let heads, builds, progress, vector, graph, revisions, deletion, workflow;
const admin = { id: 'admin', role: 'ADMIN' };

before(
  async () => {
    await env.start();
    const esPort = (await env.compose('port', 'elasticsearch', '9200'))
      .split(':')
      .pop();
    const graphPort = (await env.compose('port', 'neo4j', '7687'))
      .split(':')
      .pop();
    const config = new ConfigService({
      ELASTICSEARCH_NODE: `http://127.0.0.1:${esPort}`,
      ELASTICSEARCH_DOCUMENT_INDEX: 'test_document',
      ELASTICSEARCH_CHUNK_INDEX: 'test_chunk',
      RAG_EMBEDDING_DIMENSIONS: 2,
      // Force separate requests so every RAG scenario exercises the refresh
      // barrier and a later failed batch after earlier writes have succeeded.
      ES_BULK_MAX_CHUNKS: 1,
      RAG_KEYWORD_ANALYZER:
        process.env.INDEX_TEST_KEYWORD_ANALYZER || 'standard',
      NEO4J_URI: `bolt://127.0.0.1:${graphPort}`,
      NEO4J_USER: 'neo4j',
      NEO4J_PASSWORD: 'index-test-password',
    });
    heads = new IndexGenerationStore(
      env.source,
      new GenerationRetentionStore(env.source),
    );
    progress = new IndexBuildProgressStore(env.source);
    builds = new IndexBuildService(heads, progress);
    vector = new VectorIndexService(config, heads);
    graph = new GraphIndexService(config, heads);
    const access = new DocumentAccessService(
      env.source.getRepository(Document),
    );
    const content = {
      findByContentId: async () => ({ markdown: '# Fixture' }),
    };
    const publisher = new DocumentPipelinePublisher(
      env.runtime().outbox,
      content,
    );
    revisions = new DocumentRevisionService(env.source, content, access);
    deletion = new DocumentDeletionService(
      env.source,
      access,
      heads,
      publisher,
    );
    workflow = new DocumentWorkflowService(
      env.source,
      new DocumentPublishService(env.source, publisher, access),
      access,
    );
  },
  { timeout: Math.max(120000, env.startupWaitSeconds * 1000 + 45000) },
);

after(
  async () => {
    try {
      await vector?.onModuleDestroy();
      await graph?.onModuleDestroy();
    } finally {
      await env.close();
    }
  },
  { timeout: 120000 },
);

beforeEach(async () => {
  // Keep the infrastructure runtime alive; reset only this isolated database's state.
  await env.source.query(
    'TRUNCATE kh_index_build_progress, kh_index_generation_retention, kh_document_parse_task, kh_index_head, kh_document_release, kh_github_markdown_file, kh_github_markdown_source, kh_document, kh_pipeline_outbox, kh_pipeline_receipt',
  );
});

async function document() {
  const id = randomUUID();
  await env.source.query(
    `INSERT INTO kh_document
    (id, title, file_name, mime_type, storage_key, content_id, uploader_id, status, parse_status)
    VALUES ($1, 'Original', 'fixture.md', 'text/markdown', $2, $3, 'admin', 'PUBLISHED', 'READY')`,
    [id, `original/${id}/fixture.md`, randomUUID()],
  );
  return heads.capture(id, 1);
}

function gate() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function stage(pipeline, document, generation, label) {
  if (pipeline === 'search') {
    await vector.indexDocument({
      id: document.id,
      generation,
      document: {
        id: document.id,
        title: label,
        content: label,
        status: 'PUBLISHED',
        version: document.version,
        updatedAt: new Date().toISOString(),
      },
    });
  } else if (pipeline === 'rag') {
    await vector.stageChunks(
      document.id,
      generation,
      [0, 1].map((index) => ({
        id: `${document.id}:v${document.version}:c${index}`,
        documentId: document.id,
        version: document.version,
        chunkIndex: index,
        content: label,
        embedding: [1, 0],
      })),
    );
  } else {
    const chunkId = `${document.id}:${generation}:c0`;
    const seed = `seed:${document.id}`,
      target = `target:${document.id}`;
    await graph.stageDocument(
      document.id,
      document.version,
      generation,
      [
        {
          id: chunkId,
          documentId: document.id,
          version: document.version,
          chunkIndex: 0,
          content: label,
        },
      ],
      [
        { key: seed, name: document.id, type: 'Seed' },
        { key: target, name: 'Target', type: 'Target' },
      ],
      [
        { chunkId, entityKey: seed },
        { chunkId, entityKey: target },
      ],
      [
        {
          key: `${generation}:rel`,
          sourceKey: seed,
          targetKey: target,
          type: label,
          chunkId,
        },
      ],
    );
  }
}

function discard(pipeline, id, generation) {
  return pipeline === 'kg'
    ? graph.discardGeneration(id, generation)
    : vector.discardGeneration(pipeline, generation);
}

async function visible(pipeline, id) {
  if (pipeline === 'search') {
    return (
      await vector.searchDocuments({
        page: 1,
        pageSize: 20,
        allowedDocumentIds: [id],
      })
    ).items.map((item) => item.title);
  }
  if (pipeline === 'rag') {
    const contents = (
      await vector.searchChunks({
        queryVector: [1, 0],
        topK: 10,
        allowedDocumentIds: [id],
      })
    ).map((item) => item.content);
    const lexical = await vector.searchKeywordChunks({
      query: 'Original New Obsolete Incomplete Resurrected Replacement Staged',
      topK: 10,
      allowedDocumentIds: [id],
    });
    assert.deepEqual(
      lexical.map((item) => item.content).sort(),
      [...contents].sort(),
      'keyword chunks must obey the same publication, deletion and generation visibility as vectors',
    );
    return contents;
  }
  return (
    await graph.searchRelated({
      query: id,
      allowedDocumentIds: [id],
      maxHops: 2,
      limit: 20,
    })
  ).flatMap((item) =>
    item.relations.map((relation) => {
      assert.equal(relation.documentId, id);
      assert.ok(
        Number.isSafeInteger(relation.documentVersion) &&
          relation.documentVersion > 0,
        'graph answer dependencies must carry their indexed revision without rebuilding old generations',
      );
      return relation.type;
    }),
  );
}

async function build(pipeline, document, label) {
  return builds.build(
    document,
    pipeline,
    (generation) => stage(pipeline, document, generation, label),
    (generation) => discard(pipeline, document.id, generation),
  );
}

for (const pipeline of ['search', 'rag', 'kg']) {
  test(
    `${pipeline}: a late old build cannot replace a newer published version`,
    { timeout: 30000 },
    async () => {
      const old = await document();
      assert.equal(await build(pipeline, old, 'Original'), true);
      const staged = gate(),
        release = gate();
      const late = builds.build(
        old,
        pipeline,
        async (generation) => {
          await stage(pipeline, old, generation, 'Obsolete');
          staged.resolve();
          await release.promise;
        },
        (generation) => discard(pipeline, old.id, generation),
      );
      try {
        await staged.promise;
        await revisions.updateMetadata(old.id, { title: 'New' }, admin);
        assert.deepEqual(
          await visible(pipeline, old.id),
          [],
          'draft revisions do not expose the previous published index',
        );
        await workflow.submitForReview(old.id, admin);
        await workflow.review(old.id, { approved: true }, admin);
        const current = await heads.capture(old.id, 2);
        assert.ok(current);
        assert.equal(await build(pipeline, current, 'New'), true);
      } finally {
        release.resolve();
      }
      assert.equal(await late, false);
      const results = await visible(pipeline, old.id);
      assert.ok(results.length > 0);
      assert.ok(results.every((value) => value === 'New'));
    },
  );

  test(
    `${pipeline}: staged or partially failed rebuilds never disturb the active batch`,
    { timeout: 30000 },
    async () => {
      const current = await document();
      await build(pipeline, current, 'Original');
      const started = gate(),
        release = gate();
      const failed = builds.build(
        current,
        pipeline,
        async (generation) => {
          await stage(pipeline, current, generation, 'Incomplete');
          started.resolve();
          await release.promise;
          throw new Error('injected build failure');
        },
        (generation) => discard(pipeline, current.id, generation),
      );
      const failure = assert.rejects(failed, /build failure/);
      try {
        await started.promise;
        assert.ok(
          (await visible(pipeline, current.id)).every(
            (value) => value === 'Original',
          ),
        );
      } finally {
        release.resolve();
      }
      await failure;
      const results = await visible(pipeline, current.id);
      assert.ok(results.length > 0);
      assert.ok(results.every((value) => value === 'Original'));
    },
  );

  test(
    `${pipeline}: a deleted document cannot be resurrected by a paused rebuild`,
    { timeout: 30000 },
    async () => {
      const current = await document();
      await build(pipeline, current, 'Original');
      const started = gate(),
        release = gate();
      const late = builds.build(
        current,
        pipeline,
        async (generation) => {
          started.resolve();
          await release.promise;
          await stage(pipeline, current, generation, 'Resurrected');
        },
        (generation) => discard(pipeline, current.id, generation),
      );
      try {
        await started.promise;
        await deletion.remove(current.id, admin);
        assert.equal(
          (
            await env.source.query(
              'SELECT * FROM kh_index_head WHERE document_id = $1 AND deleted',
              [current.id],
            )
          ).length,
          3,
        );
        assert.equal(
          (await env.source.query('SELECT * FROM kh_pipeline_outbox')).length,
          4,
        );
        await vector.deleteDocument(current.id, 'search');
        await vector.deleteDocument(current.id, 'rag');
        await graph.deleteDocument(current.id);
      } finally {
        release.resolve();
      }
      assert.equal(await late, false);
      assert.deepEqual(await visible(pipeline, current.id), []);
      assert.equal(await heads.capture(current.id, current.version), null);
    },
  );
}

test('deletion task insertion failure rolls back metadata deletion and all tombstones', async () => {
  const current = await document();
  await build('rag', current, 'Original');
  const access = new DocumentAccessService(env.source.getRepository(Document));
  const failing = new DocumentDeletionService(env.source, access, heads, {
    deleteDocument: async (_document, manager) => {
      await env.runtime().outbox.enqueue(manager, 'document.search.delete', {
        documentId: current.id,
      });
      throw new Error('injected deletion outbox failure');
    },
  });
  await assert.rejects(failing.remove(current.id, admin), /outbox failure/);
  assert.ok(await heads.capture(current.id, 1));
  assert.equal(
    (await env.source.query('SELECT * FROM kh_index_head WHERE deleted'))
      .length,
    0,
  );
  assert.equal(
    (await env.source.query('SELECT * FROM kh_pipeline_outbox')).length,
    0,
  );
  assert.ok(
    (await visible('rag', current.id)).every((value) => value === 'Original'),
  );
});

test('a real Elasticsearch partial bulk failure cannot expose an incomplete vector batch', async () => {
  const current = await document();
  await build('rag', current, 'Original');
  await assert.rejects(
    builds.build(
      current,
      'rag',
      (generation) =>
        vector.stageChunks(current.id, generation, [
          {
            id: `${current.id}:good`,
            documentId: current.id,
            version: 1,
            chunkIndex: 0,
            content: 'Incomplete',
            embedding: [1, 0],
          },
          {
            id: `${current.id}:bad`,
            documentId: current.id,
            version: 1,
            chunkIndex: 1,
            content: 'Invalid',
            embedding: [1, 0, 0],
          },
        ]),
      (generation) => vector.discardGeneration('rag', generation),
    ),
    /one or more chunks/,
  );
  const results = await visible('rag', current.id);
  assert.equal(results.length, 2);
  assert.ok(results.every((value) => value === 'Original'));
});

test('an empty complete vector batch replaces the visible head without exposing old chunks', async () => {
  const current = await document();
  await build('rag', current, 'Original');
  assert.equal(
    await builds.build(
      current,
      'rag',
      (generation) => vector.stageChunks(current.id, generation, []),
      (generation) => vector.discardGeneration('rag', generation),
    ),
    true,
  );
  assert.deepEqual(await visible('rag', current.id), []);
});

test('concurrent metadata revisions serialize and preserve both changes with distinct revisions', async () => {
  const current = await document();
  await Promise.all([
    revisions.updateMetadata(current.id, { title: 'New title' }, admin),
    revisions.updateMetadata(current.id, { category: 'New category' }, admin),
  ]);
  const result = await env.source
    .getRepository(Document)
    .findOneBy({ id: current.id });
  assert.equal(result.version, 3);
  assert.equal(result.title, 'New title');
  assert.equal(result.category, 'New category');
  assert.equal(result.status, 'DRAFT');
});

test('retired generations receive a grace period and collection preserves current and staged data', async () => {
  const current = await document();
  const registry = new GenerationRetentionStore(env.source);
  await build('rag', current, 'Original');
  const [original] = await heads.active('rag', [current.id]);
  const staging = randomUUID();
  await stage('rag', current, staging, 'Staged');
  await build('rag', current, 'Replacement');
  const [active] = await heads.active('rag', [current.id]);
  assert.deepEqual(await registry.candidates(86400000), []);
  await env.source.query(
    "UPDATE kh_index_generation_retention SET retired_at=clock_timestamp()-INTERVAL '2 days' WHERE generation=$1",
    [original],
  );
  const candidates = await registry.candidates(86400000);
  assert.deepEqual(
    candidates.map((item) => item.generation),
    [original],
  );
  await assert.rejects(
    registry.collect(original, async () => {
      throw new Error('cleanup offline');
    }),
    /offline/,
  );
  assert.equal((await registry.candidates(86400000)).length, 1);
  await registry.collect(original, () =>
    vector.discardGeneration('rag', original),
  );
  assert.deepEqual(await registry.candidates(86400000), []);
  assert.deepEqual(await heads.active('rag', [current.id]), [active]);
  assert.ok(
    (await visible('rag', current.id)).every((text) => text === 'Replacement'),
  );
  const remaining = await vector['client'].search({
    index: 'test_chunk',
    query: { term: { generation_id: staging } },
  });
  assert.equal(remaining.hits.hits.length, 2);
  let touched = false;
  await registry.collect(active, async () => {
    touched = true;
  });
  assert.equal(touched, false);
});

test('build progress is monotonic, isolated per attempt and immutable after completion', async () => {
  const current = await document();
  const first = randomUUID(),
    second = randomUUID();
  await progress.start(current, 'rag', first);
  await progress.start(current, 'rag', second);
  await Promise.all([
    progress.report(first, 'embedding', 4, 6),
    progress.report(first, 'embedding', 2, 6),
  ]);
  await progress.report(first, 'chunk');
  const rows = () =>
    env.source.query(
      'SELECT * FROM kh_index_build_progress WHERE generation=$1',
      [first],
    );
  let [row] = await rows();
  assert.equal(row.stage, 'embedding');
  assert.equal(row.completed, 4);
  assert.equal(row.total, 6);
  assert.equal((await progress.latest(current.id))[0].generation, second);
  await progress.report(first, 'index_write', 0, 6);
  await progress.finish(first, 'failed');
  await progress.report(first, 'complete', 6, 6);
  await progress.finish(first, 'succeeded');
  [row] = await rows();
  assert.equal(row.state, 'failed');
  assert.equal(row.stage, 'index_write');
  assert.equal(row.completed, 0);
  assert.ok(row.finished_at);
  assert.equal((await progress.latest(current.id))[0].state, 'running');
  await progress.finish(second, 'succeeded');
  assert.equal((await progress.latest(current.id))[0].stage, 'complete');
});

test('obsolete snapshots cannot create attempts and deleting a document removes all progress', async () => {
  const current = await document();
  const generation = randomUUID();
  await progress.start({ ...current, version: 99 }, 'rag', randomUUID());
  assert.deepEqual(await progress.latest(current.id), []);
  await progress.start(
    { ...current, contentId: randomUUID() },
    'rag',
    randomUUID(),
  );
  assert.deepEqual(await progress.latest(current.id), []);
  await progress.start(current, 'rag', generation);
  await env.source.query('DELETE FROM kh_document WHERE id=$1', [current.id]);
  await progress.report(generation, 'embedding', 1, 2);
  await progress.finish(generation, 'failed');
  await progress.start(current, 'rag', randomUUID());
  assert.deepEqual(await progress.latest(current.id), []);
});

test('pruning removes only old obsolete status history and preserves latest attempts and index heads', async () => {
  const current = await document();
  await build('rag', current, 'Original');
  const headsBefore = await heads.active('rag', [current.id]);
  const old = (await progress.latest(current.id))[0].generation;
  const latest = randomUUID(),
    otherPipeline = randomUUID();
  await progress.start(current, 'rag', latest);
  await progress.start(current, 'kg', otherPipeline);
  await env.source.query(
    "UPDATE kh_index_build_progress SET updated_at=clock_timestamp()-INTERVAL '31 days'",
  );
  await progress.prune();
  const rows = await env.source.query(
    'SELECT generation FROM kh_index_build_progress WHERE document_id=$1',
    [current.id],
  );
  assert.deepEqual(
    rows.map((r) => r.generation).sort(),
    [latest, otherPipeline].sort(),
  );
  assert.ok(!rows.some((r) => r.generation === old));
  assert.deepEqual(await heads.active('rag', [current.id]), headsBefore);
  assert.ok(
    (await visible('rag', current.id)).every((text) => text === 'Original'),
  );
});

test('real build attempts record pre-write failure and uncertain activation without discarding possible active data', async () => {
  const current = await document();
  await assert.rejects(
    builds.build(
      current,
      'rag',
      async (_generation, report) => {
        await report('embedding', 2, 6);
        throw new Error('model unavailable');
      },
      async () => {},
    ),
    /model unavailable/,
  );
  assert.equal((await progress.latest(current.id))[0].state, 'failed');
  assert.equal((await progress.latest(current.id))[0].completed, 2);
  const uncertain = new IndexBuildService(
    {
      activate: async () => {
        throw new Error('COMMIT outcome unknown');
      },
    },
    progress,
  );
  let discarded = false;
  await assert.rejects(
    uncertain.build(
      current,
      'rag',
      async () => {},
      async () => {
        discarded = true;
      },
    ),
    /COMMIT outcome/,
  );
  assert.equal(discarded, false);
  assert.equal(
    (await progress.latest(current.id))[0].state,
    'activation_unknown',
  );
});
for (const reason of [
  new GraphExtractionParseError('ended at the output limit'),
  new GraphExtractionTimeoutError(35000),
]) {
  test(`KG ${reason.name} records partial progress and preserves the old graph`, async () => {
    const current = await document();
    assert.equal(await build('kg', current, 'Original'), true);
    const active = await heads.active('kg', [current.id]);
    const processed = [];
    const rebuild = new KgPipelineService(
      { findByContentId: async () => ({ markdown: '# Source', tables: [] }) },
      {
        forContent: async () =>
          ['complete', 'failed', 'unattempted'].map((content) => ({
            content,
            ranges: [],
          })),
      },
      new GraphExtractionService({
        extract: async (content) => {
          processed.push(content);
          if (content === 'failed') throw reason;
          return {
            entities: [{ name: 'Partial', type: 'Seed' }],
            relations: [],
          };
        },
      }),
      graph,
      heads,
      builds,
    );
    await assert.rejects(rebuild.rebuildDocument(current.id, current.version), {
      name: reason.name,
    });
    const [latest] = await progress.latest(current.id);
    assert.equal(latest.state, 'failed');
    assert.equal(latest.stage, 'graph_extract');
    assert.equal(latest.completed, 1);
    assert.equal(latest.total, 3);
    assert.deepEqual(processed, ['complete', 'failed']);
    assert.deepEqual(await heads.active('kg', [current.id]), active);
    assert.deepEqual(await visible('kg', current.id), ['Original']);
    const staged = await graph.driver.executeQuery(
      'MATCH (d:KnowledgeDocument {id: $id, generationId: $generation}) RETURN count(d) AS total',
      { id: current.id, generation: latest.generation },
    );
    assert.equal(staged.records[0].get('total').toNumber(), 0);
  });
}
test('keyword chunks restrict results to allowed documents and return no hits for unmatched terms', async () => {
  const allowed = await document(),
    hidden = await document();
  await build('rag', allowed, 'AccessWord');
  await build('rag', hidden, 'AccessWord');
  const input = { query: 'AccessWord', topK: 10 };
  const results = await vector.searchKeywordChunks({
    ...input,
    allowedDocumentIds: [allowed.id],
  });
  assert.equal(results.length, 2);
  assert.ok(
    results.every(
      (item) => item.documentId === allowed.id && item.content === 'AccessWord',
    ),
  );
  assert.deepEqual(
    await vector.searchKeywordChunks({ ...input, allowedDocumentIds: [] }),
    [],
  );
  assert.deepEqual(
    await vector.searchKeywordChunks({ ...input, query: 'zzznomatchzzz' }),
    [],
  );
});

test('only current standalone declarations can supply a directed graph path', async () => {
  const intake = await document();
  const archive = await document();
  const first =
    'Route: [ops.atlas|AtlasDesk] -forwards-to-> [ops.relay|RelayHub]';
  const last =
    'Route: [ops.relay|RelayHub] -archives-to-> [ops.vault|NorthVault]';
  const example = `# Example\n\n~~~text\n${last}\n~~~`;
  const scope = [intake, archive].map(({ id, version }) => ({
    documentId: id,
    version,
  }));
  const read = (allowed = scope) =>
    graph.directedRoutes('atlasdesk', 'northvault', allowed);
  assert.equal(await build('kg', intake, first), true);
  assert.equal(await build('kg', archive, example), true);
  assert.deepEqual(await read(), []);
  assert.equal(await build('kg', archive, last), true);
  assert.deepEqual(
    (await read()).map((route) => route.map(({ quote }) => quote)),
    [[first, last]],
  );
  assert.deepEqual(await read([scope[0]]), []);
  assert.equal(await build('kg', archive, example), true);
  assert.deepEqual(await read(), []);
});

async function stageRouteRag(doc, texts) {
  assert.equal(
    await builds.build(
      doc,
      'rag',
      (generation) =>
        vector.stageChunks(
          doc.id,
          generation,
          texts.map((content, index) => ({
            id: `${doc.id}:v${doc.version}:c${index}`,
            documentId: doc.id,
            version: doc.version,
            chunkIndex: index,
            content,
            embedding: [1, 0],
          })),
        ),
      (generation) => discard('rag', doc.id, generation),
    ),
    true,
  );
}

async function stageDeclaredRoute(doc, texts, includeLegacy = false) {
  assert.equal(
    await builds.build(
      doc,
      'kg',
      (generation) => {
        const chunkId = `${doc.id}:v${doc.version}:c0:${generation}`;
        const from = `${doc.id}:inbox`;
        const to = `${doc.id}:digest`;
        return graph.stageDocument(
          doc.id,
          doc.version,
          generation,
          texts.map((content, index) => ({
            id: `${doc.id}:v${doc.version}:c${index}:${generation}`,
            documentId: doc.id,
            version: doc.version,
            chunkIndex: index,
            content,
          })),
          includeLegacy
            ? [
                { key: from, name: 'Inbox', type: 'Tool' },
                { key: to, name: 'Digest', type: 'Tool' },
              ]
            : [],
          includeLegacy
            ? [
                { chunkId, entityKey: from },
                { chunkId, entityKey: to },
              ]
            : [],
          includeLegacy
            ? [
                {
                  key: `${doc.id}:related`,
                  sourceKey: from,
                  targetKey: to,
                  type: '相关',
                  chunkId,
                },
              ]
            : [],
        );
      },
      (generation) => discard('kg', doc.id, generation),
    ),
    true,
  );
  await stageRouteRag(doc, texts);
}

async function openRouteHttp(
  t,
  enabled = true,
  wrapReview = (routes) => routes,
) {
  const repository = env.source.getRepository(Document);
  const documents = new DocumentQueryService(
    repository,
    {},
    new DocumentAccessService(repository),
  );
  const config = new ConfigService({
    GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED: String(enabled),
  });
  const evidence = new DirectedRouteEvidenceService(
    documents,
    graph,
    heads,
    vector,
  );
  const legacy = new KnowledgeGraphQueryService(documents, graph);
  const routes = new GraphRouteLookupService(config, evidence);
  const discovery = new GraphDiscoveryService(
    config,
    legacy,
    documents,
    graph,
    wrapReview(routes),
  );
  const module = await Test.createTestingModule({
    controllers: [KnowledgeGraphController, SourceController],
    providers: [
      GraphOperationTelemetry,
      {
        provide: GraphDiscoveryService,
        useValue: discovery,
      },
      {
        provide: GraphRouteLookupService,
        useValue: routes,
      },
      {
        provide: SourceQueryService,
        useValue: new SourceQueryService(documents, heads, vector, {
          select: async () => [],
        }),
      },
    ],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  t.after(() => app.close());
  const reader = { id: 'route-reader', team: 'ops', role: 'MEMBER' };
  const outsider = { id: 'route-outsider', team: 'billing', role: 'MEMBER' };
  const jwt = new JwtService({ secret: randomUUID() });
  app.useGlobalGuards(
    new AuthGuard(new Reflector(), jwt, {
      findById: async (id) => [reader, outsider].find((user) => user.id === id),
      toAuthUser: (user) => user,
    }),
  );
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const request = (path, query, account = 'reader') => ({
    url: `${base}/${path}?${new URLSearchParams(query)}`,
    headers:
      account === null
        ? {}
        : {
            authorization: `Bearer ${jwt.sign({ sub: account === 'reader' ? reader.id : outsider.id })}`,
          },
  });
  const get = (path, query, account) => {
    const { url, headers } = request(path, query, account);
    return fetch(url, {
      headers,
      signal: AbortSignal.timeout(7000),
    });
  };
  return Object.assign(get, {
    request,
    reviewStats: () => discovery.reviewStats(),
  });
}

test(
  'explicit route HTTP returns only current authorized complete paths',
  { timeout: 60000 },
  async (t) => {
    const intake = await document();
    const relay = await document();
    const forward =
      'Route: [ops.start|Inbox] -forwards-to-> [ops.bridge|Bridge]';
    const archive = 'Route: [ops.start|Inbox] -archives-to-> [ops.end|History]';
    const onward =
      'Route: [ops.bridge|BridgeV2] -forwards-to-> [ops.end|History]';
    const forwardingText = 'Inbox hands new work to its bridge.';
    const archiveText = 'Inbox archives closed work to History.';
    const onwardText = 'The bridge forwards inbox messages to History.';
    const annotation = (declaration, quote) =>
      `${declaration}\nRoute-Support: ${quote}`;
    const relayText = [onwardText, annotation(onward, onwardText)];
    const scope = (doc, team, visibility) =>
      env.source.query(
        'UPDATE kh_document SET team=$2, permissions=$3 WHERE id=$1',
        [doc.id, team, { visibility }],
      );
    await scope(intake, 'ops', 'PUBLIC');
    await scope(relay, 'ops', 'TEAM');
    await stageDeclaredRoute(
      intake,
      [
        forwardingText,
        annotation(forward, forwardingText),
        `${archiveText}\n\n${annotation(archive, archiveText)}`,
      ],
      true,
    );
    await stageDeclaredRoute(relay, relayText);
    await withIndexGraph((driver) =>
      driver.executeQuery('CALL db.clearQueryCaches()'),
    );
    const discoveryFailures = [];
    const discover = graph.declaredNeighborhood.bind(graph);
    t.mock.method(graph, 'declaredNeighborhood', async (...args) => {
      try {
        return await discover(...args);
      } catch (error) {
        discoveryFailures.push(error?.code ?? error?.name);
        throw error;
      }
    });
    const get = await openRouteHttp(t);
    const request = {
      fromId: 'ops.start',
      toId: 'ops.end',
      kind: 'forwards-to',
    };
    const lookup = (query = request, account) =>
      get('graph/route', query, account);
    const search = async (query, account, maxHops = 2) => {
      const response = await get(
        'graph/search',
        { query, maxHops, limit: 12 },
        account,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.match(response.headers.get('x-request-id'), /^[a-f0-9-]{36}$/);
      return (await response.json()).items;
    };
    const hops = async (query, account) => {
      const response = await lookup(query, account);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.match(response.headers.get('x-request-id'), /^[a-f0-9-]{36}$/);
      return (await response.json()).hops;
    };
    const firstSearch = performance.now();
    const both = await search('Inbox');
    assert.ok(
      both.some(({ relations }) =>
        relations.some(({ type, source }) => type === '相关' && !source),
      ),
    );
    assert.ok(
      both.some(
        ({ relations }) =>
          relations.length === 2 &&
          relations.every(({ source }) => source?.quote),
      ),
      `first unified search: ${JSON.stringify({
        elapsedMs: Math.round(performance.now() - firstSearch),
        ...get.reviewStats(),
        discoveryFailures,
      })}`,
    );
    assert.ok(
      (await search('History')).some(
        ({ relations }) =>
          relations.length === 2 &&
          relations.every(({ source }) => source?.quote),
      ),
    );
    const disabled = await openRouteHttp(t, false);
    const rolledBack = await disabled('graph/search', {
      query: 'Inbox',
      maxHops: 2,
      limit: 12,
    });
    assert.equal(rolledBack.status, 200);
    assert.deepEqual(
      (await rolledBack.json()).items,
      both.filter(({ relations }) => relations.every(({ source }) => !source)),
    );
    assert.equal((await disabled('graph/route', request)).status, 404);
    assert.equal(disabled.reviewStats().admitted, 0);
    const original = await hops();
    assert.ok(
      (await search('Inbox', 'reader', 1)).every(
        ({ relations }) => relations.length === 1,
      ),
    );
    assert.deepEqual(await search('bridgev2', 'outsider'), []);
    assert.equal(
      (await get('graph/search', { query: 'Inbox' }, null)).status,
      401,
    );
    assert.deepEqual(
      original.map(({ quote }) => quote),
      [forward, onward],
    );
    assert.deepEqual(
      (await hops({ ...request, kind: 'archives-to' })).map(
        ({ quote }) => quote,
      ),
      [archive],
    );
    assert.deepEqual(
      await hops({ ...request, fromId: request.toId, toId: request.fromId }),
      [],
    );
    assert.equal((await lookup(request, null)).status, 401);
    assert.equal((await lookup({ ...request, kind: 'links-to' })).status, 400);
    assert.deepEqual(await hops(request, 'outsider'), []);
    for (const { documentId, sourceReference, quote, support } of original) {
      const source = await get(
        `documents/${documentId}/source`,
        sourceReference,
      );
      assert.equal(source.status, 200);
      assert.ok((await source.json()).excerpt.includes(quote));
      const proof = await get(
        `documents/${documentId}/source`,
        support.sourceReference,
      );
      assert.equal(proof.status, 200);
      assert.deepEqual((await proof.json()).excerpt, support.quote);
      assert.notEqual(
        support.sourceReference.chunkIndex,
        sourceReference.chunkIndex,
      );
    }
    const last = original[1];
    const readLast = (account) =>
      get(`documents/${last.documentId}/source`, last.sourceReference, account);
    const readProof = (account) =>
      get(
        `documents/${last.documentId}/source`,
        last.support.sourceReference,
        account,
      );
    assert.equal((await readLast('outsider')).status, 403);
    assert.equal((await readProof('outsider')).status, 403);
    await scope(relay, 'ops', 'PRIVATE');
    assert.deepEqual(await search('bridgev2'), []);
    assert.deepEqual(await hops(), []);
    assert.equal((await readLast()).status, 403);
    await scope(relay, 'ops', 'TEAM');
    assert.deepEqual(await hops(), original);
    await stageRouteRag(relay, [
      'The separate supporting body has changed.',
      relayText[1],
    ]);
    assert.deepEqual(await search('bridgev2'), []);
    assert.deepEqual(await hops(), []);
    assert.equal((await readLast()).status, 409);
    assert.equal((await readProof()).status, 409);
    await stageRouteRag(relay, relayText);
    assert.deepEqual(
      (await hops()).map(({ quote }) => quote),
      [forward, onward],
    );
    const alternate = await document();
    await scope(alternate, 'ops', 'TEAM');
    await stageDeclaredRoute(alternate, [
      'Inbox delivers work directly to History.',
      annotation(
        'Route: [ops.start|Intake] -forwards-to-> [ops.end|History]',
        'Inbox delivers work directly to History.',
      ),
    ]);
    assert.deepEqual(await hops(), []);
    assert.ok(
      (await search('Inbox')).every(
        ({ relations }) =>
          !(relations.length === 2 && relations.every(({ source }) => source)),
      ),
    );
    await scope(alternate, 'ops', 'PRIVATE');
    assert.equal((await hops()).length, 2);
    assert.equal(
      await build('kg', relay, 'No current graph declaration.'),
      true,
    );
    assert.deepEqual(await hops(), []);
    assert.equal((await hops({ ...request, kind: 'archives-to' })).length, 1);

    await env.source.query(
      'UPDATE kh_document SET version=2, content_id=$2 WHERE id=$1',
      [relay.id, randomUUID()],
    );
    const published = await heads.capture(relay.id, 2);
    const replacement = onward.replace('BridgeV2', 'BridgePublished');
    assert.deepEqual(await hops(), []);
    await stageDeclaredRoute(published, [
      onwardText,
      annotation(replacement, onwardText),
    ]);
    const restored = await hops();
    assert.deepEqual(
      restored.map(({ quote }) => quote),
      [forward, replacement],
    );
    assert.equal(restored[1].sourceReference.version, 2);
    assert.equal(restored[1].support.sourceReference.version, 2);
    assert.deepEqual(await search('bridgev2'), []);
    assert.ok(
      (await search('BridgePublished')).some(({ relations }) =>
        relations.some(({ source }) => source?.reference.version === 2),
      ),
    );
    assert.equal((await readLast()).status, 409);
  },
);

async function stageDiscoveryMatrix() {
  const documents = {};
  for (const entry of [
    {
      id: 'intake',
      edge: '[matrix.inbox|Inbox] -forwards-to-> [matrix.relay|Relay]',
      team: 'ops',
      visibility: 'PUBLIC',
      legacy: true,
    },
    {
      id: 'relay',
      edge: '[matrix.relay|Relay] -forwards-to-> [matrix.queue|Queue]',
      team: 'ops',
      visibility: 'TEAM',
    },
    {
      id: 'vault',
      edge: '[matrix.queue|Queue] -forwards-to-> [matrix.vault|Vault]',
      team: 'ops',
      visibility: 'TEAM',
    },
    {
      id: 'archive',
      edge: '[matrix.vault|Vault] -archives-to-> [matrix.history|History]',
      team: 'ops',
      visibility: 'PUBLIC',
    },
    {
      id: 'billing',
      edge: '[billing.inbox|Inbox] -forwards-to-> [billing.ledger|Ledger]',
      team: 'billing',
      visibility: 'TEAM',
    },
  ]) {
    const doc = await document();
    const quote = `The synthetic ${entry.id} workflow records this step.`;
    const contents = [quote, `Route: ${entry.edge}\nRoute-Support: ${quote}`];
    await env.source.query(
      'UPDATE kh_document SET team=$2, permissions=$3 WHERE id=$1',
      [doc.id, entry.team, { visibility: entry.visibility }],
    );
    await stageDeclaredRoute(doc, contents, entry.legacy);
    documents[entry.id] = { id: doc.id, quote };
  }
  return documents;
}

const discoveryCases = [
  {
    name: 'outgoing-three-hop',
    query: ' Inbox ',
    chain: ['intake', 'relay', 'vault'],
    legacy: true,
  },
  {
    name: 'incoming-three-hop',
    query: 'VAULT',
    chain: ['intake', 'relay', 'vault'],
  },
  {
    name: 'middle-stable-id',
    query: 'matrix.queue',
    chain: ['intake', 'relay', 'vault'],
  },
  {
    name: 'middle-alias',
    query: 'Relay',
    chain: ['intake', 'relay', 'vault'],
  },
  {
    name: 'middle-two-hop-budget',
    query: 'Relay',
    maxHops: 2,
    chain: ['intake', 'relay'],
  },
  {
    name: 'one-hop-budget',
    query: 'Inbox',
    maxHops: 1,
    chain: ['intake'],
    legacy: true,
  },
  {
    name: 'two-hop-budget',
    query: 'Inbox',
    maxHops: 2,
    chain: ['intake', 'relay'],
    legacy: true,
  },
  {
    name: 'single-result-budget',
    query: 'Inbox',
    limit: 1,
    chain: ['intake'],
    legacy: true,
  },
  {
    name: 'separate-archive',
    query: 'History',
    chain: ['archive'],
    kind: '归档',
  },
  {
    name: 'same-name-other-team',
    query: 'Inbox',
    account: 'outsider',
    chain: ['billing'],
    legacy: true,
  },
  { name: 'unknown', query: 'does-not-exist' },
  { name: 'legacy-only', query: 'Digest', legacy: true },
];

function assertDiscoveryResult(testCase, base, fused, documents) {
  const {
    name,
    chain,
    legacy,
    kind = '转发',
    maxHops = 3,
    limit = 12,
    account,
  } = testCase;
  assert.equal(base.items.length, legacy ? 1 : 0, `${name}: legacy fixture`);
  assert.equal(
    base.items.some(({ relations }) => relations.some(({ source }) => source)),
    false,
    `${name}: feature should be disabled`,
  );
  assert.equal(fused.query, testCase.query.trim());
  assert.equal(fused.maxHops, maxHops);
  assert.ok(fused.items.length <= limit, `${name}: result limit`);
  const verified = fused.items.filter(({ relations }) =>
    relations.some(({ source }) => source),
  );
  if (chain)
    assert.ok(
      verified.some(
        ({ relations }) =>
          JSON.stringify(relations.map(({ source }) => source?.quote)) ===
            JSON.stringify(chain.map((id) => documents[id].quote)) &&
          relations.every(({ type }) => type === kind),
      ),
      `${name}: missing complete chain (${JSON.stringify(verified.map(({ relations }) => relations.map(({ source }) => source?.quote)))})`,
    );
  else assert.deepEqual(fused, base, `${name}: results changed without proof`);
  if (chain && legacy && limit !== 1)
    assert.ok(
      fused.items.some(
        (path) => JSON.stringify(path) === JSON.stringify(base.items[0]),
      ),
      `${name}: legacy displaced`,
    );
  const allowed = new Set(
    (account === 'outsider'
      ? ['intake', 'archive', 'billing']
      : ['intake', 'relay', 'vault', 'archive']
    ).map((id) => documents[id].id),
  );
  for (const { entities, relations } of fused.items) {
    assert.ok(
      relations.length <= maxHops && entities.length === relations.length + 1,
      `${name}: path shape`,
    );
    assert.ok(
      relations.every(({ documentId }) => allowed.has(documentId)),
      `${name}: non-visible document`,
    );
  }
  for (const { relations } of verified) {
    assert.equal(
      new Set(relations.map(({ type }) => type)).size,
      1,
      `${name}: mixed relation types`,
    );
    for (const { source, documentId, documentVersion } of relations) {
      assert.ok(
        source?.reference?.contentId && source.reference.generation,
        `${name}: incomplete proof`,
      );
      assert.equal(source.reference.version, documentVersion);
      assert.ok(
        Object.values(documents).some(
          ({ id, quote }) => id === documentId && quote === source.quote,
        ),
      );
    }
  }
}

test(
  'explicit route HTTP exercises unified discovery across three rounds and concurrent paired load',
  { timeout: 60000 },
  async (t) => {
    const documents = await stageDiscoveryMatrix();
    const baseline = await openRouteHttp(t, false);
    const candidate = await openRouteHttp(t);
    const read = async (client, testCase) => {
      const { query, maxHops = 3, limit = 12, account } = testCase;
      const start = performance.now();
      const response = await client(
        'graph/search',
        { query, maxHops, limit },
        account,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const body = await response.json();
      return { body, ms: Math.round(performance.now() - start) };
    };
    const samples = { sequential: [[], []], concurrent: [[], []] };
    const stable = new Map();
    const compare = async (testCase, reverse, timings) => {
      const clients = [baseline, candidate];
      const measurements = [];
      for (const arm of reverse ? [1, 0] : [0, 1]) {
        measurements[arm] = await read(clients[arm], testCase);
        timings[arm].push(measurements[arm].ms);
      }
      const [base, fused] = measurements.map(({ body }) => body);
      assertDiscoveryResult(testCase, base, fused, documents);
      if (stable.has(testCase.name))
        assert.deepEqual(
          fused,
          stable.get(testCase.name),
          `${testCase.name}: unstable result`,
        );
      else stable.set(testCase.name, fused);
    };
    for (let round = 0; round < 3; round++) {
      const order = round % 2 ? [...discoveryCases].reverse() : discoveryCases;
      for (const testCase of order)
        await compare(testCase, round % 2, samples.sequential);
    }
    const proof = stable
      .get('outgoing-three-hop')
      .items.find(({ relations }) => relations.length === 3).relations;
    for (const { documentId, source } of proof) {
      const response = await candidate(
        `documents/${documentId}/source`,
        source.reference,
      );
      assert.equal(response.status, 200);
      assert.equal((await response.json()).excerpt, source.quote);
    }
    let issued = 0;
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        while (issued < 80) {
          const sequence = issued++;
          await compare(
            discoveryCases[sequence % discoveryCases.length],
            sequence % 2,
            samples.concurrent,
          );
        }
      }),
    );
    t.diagnostic(
      JSON.stringify({
        cases: discoveryCases.length,
        rounds: 3,
        concurrency: 8,
        sequential: samples.sequential.map(latency),
        concurrent: samples.concurrent.map(latency),
      }),
    );
  },
);

test('explicit route HTTP preserves completed proof when a sibling review times out', async (t) => {
  const documents = await stageDiscoveryMatrix();
  let expired = false;
  const get = await openRouteHttp(t, true, (routes) => ({
    read(request, user, signal, scope) {
      if (request.fromId !== 'matrix.inbox' || request.toId !== 'matrix.relay')
        return routes.read(request, user, signal, scope);
      return new Promise((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            expired = true;
            resolve({ ...request, hops: [] });
          },
          { once: true },
        );
      });
    },
  }));
  const response = await get('graph/search', {
    query: 'Inbox',
    maxHops: 3,
    limit: 12,
  });
  assert.equal(response.status, 200);
  assert.equal(expired, true);
  const { items } = await response.json();
  const verified = items.filter(({ relations }) =>
    relations.every(({ source }) => source),
  );
  assert.deepEqual(
    verified.map(({ relations }) =>
      relations.map(({ source }) => source.quote),
    ),
    [
      [documents.intake.quote, documents.relay.quote],
      [documents.intake.quote, documents.relay.quote, documents.vault.quote],
    ],
  );
  assert.ok(
    items.some(({ relations }) =>
      relations.some(({ type }) => type === '相关'),
    ),
  );
  const { documentId, source } = verified[1].relations[2];
  const read = await get(`documents/${documentId}/source`, source.reference);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).excerpt, source.quote);
});

test('explicit route HTTP bounds admission while timed-out reviews are still draining', async (t) => {
  await stageDiscoveryMatrix();
  const gate = Promise.withResolvers();
  const occupied = Promise.withResolvers();
  const drained = Promise.withResolvers();
  t.after(() => gate.resolve());
  let holding = false;
  let active = 0;
  let accepted = 0;
  const get = await openRouteHttp(t, true, (routes) => ({
    async read(request, user, signal, scope) {
      if (!holding) return routes.read(request, user, signal, scope);
      active++;
      if (request.toId === 'matrix.relay' && ++accepted === 8)
        occupied.resolve();
      try {
        await gate.promise;
        return { ...request, hops: [] };
      } finally {
        if (--active === 0) drained.resolve();
      }
    },
  }));
  const search = async () => {
    const response = await get('graph/search', {
      query: 'Inbox',
      maxHops: 3,
      limit: 12,
    });
    assert.equal(response.status, 200);
    return (await response.json()).items;
  };
  const healthy = await search();
  assert.ok(healthy.some(({ relations }) => relations.length === 3));
  const expectedFallback = healthy.filter(({ relations }) =>
    relations.every(({ source }) => !source),
  );
  assert.equal(expectedFallback.length, 1);

  holding = true;
  const requests = Array.from({ length: 8 }, search);
  const batch = Promise.all(requests);
  void batch.catch(() => {});
  await Promise.race([
    occupied.promise,
    Promise.race(requests).then(() => assert.fail('Review slots did not fill')),
  ]);
  const beforeOverflow = active;
  const overflow = await Promise.all(Array.from({ length: 12 }, search));
  assert.deepEqual(overflow, Array(12).fill(expectedFallback));
  assert.deepEqual(await batch, Array(8).fill(expectedFallback));
  assert.deepEqual(await search(), expectedFallback);
  assert.equal(active, beforeOverflow);
  assert.equal(accepted, 8);
  assert.deepEqual(get.reviewStats(), {
    admitted: 9,
    queueFull: 4,
    queueExpired: 9,
    reviewDeadline: 8,
    reviewFailure: 0,
    candidateFailure: 0,
  });

  holding = false;
  gate.resolve();
  await drained.promise;
  assert.deepEqual(await search(), healthy);
});

test('explicit route HTTP bounds reviewed discovery for a high-fanout seed', async (t) => {
  const doc = await document();
  await env.source.query(
    'UPDATE kh_document SET team=$2, permissions=$3 WHERE id=$1',
    [doc.id, 'ops', { visibility: 'TEAM' }],
  );
  const branches = Array.from({ length: 12 }, (_, index) => {
    const suffix = String(index).padStart(2, '0');
    const id = `fanout.target-${suffix}`;
    const quote = `Hub sends work to Target ${suffix}.`;
    const statement = `Route: [fanout.hub|Hub] -forwards-to-> [${id}|Target-${suffix}]`;
    return { id, quote, statement };
  });
  await stageDeclaredRoute(
    doc,
    [...branches]
      .reverse()
      .flatMap(({ quote, statement }) => [
        quote,
        `${statement}\nRoute-Support: ${quote}`,
      ]),
  );
  const discover = graph.declaredNeighborhood.bind(graph);
  const neighborhood = [];
  t.mock.method(graph, 'declaredNeighborhood', async (...args) => {
    const start = performance.now();
    const attempt = { status: 'pending' };
    neighborhood.push(attempt);
    try {
      const candidates = await discover(...args);
      Object.assign(attempt, {
        status: 'complete',
        count: candidates.length,
        ms: Math.round(performance.now() - start),
      });
      return candidates;
    } catch (error) {
      Object.assign(attempt, {
        status: 'failed',
        code: error?.code ?? error?.name,
        ms: Math.round(performance.now() - start),
      });
      throw error;
    }
  });
  const reads = { started: 0, completed: 0, withHops: 0, failed: 0 };
  const get = await openRouteHttp(t, true, (routes) => ({
    async read(request, user, signal, proof) {
      reads.started++;
      try {
        const route = await routes.read(request, user, signal, proof);
        reads.completed++;
        if (route.hops.length) reads.withHops++;
        return route;
      } catch (error) {
        reads.failed++;
        throw error;
      }
    },
  }));
  const search = async (limit, query = 'Hub', maxHops = 3) => {
    const response = await get('graph/search', {
      query,
      maxHops,
      limit,
    });
    assert.equal(response.status, 200);
    return (await response.json()).items;
  };
  const started = performance.now();
  const paths = await search(12);
  t.diagnostic(
    JSON.stringify({
      firstSearchMs: Math.round(performance.now() - started),
      review: get.reviewStats(),
      neighborhood,
      reads,
    }),
  );
  assert.deepEqual(
    paths.map(({ entities, relations }) => ({
      endpoint: entities[1]?.key,
      sources: relations.map(({ source }) => source?.quote),
    })),
    branches.slice(0, 6).map(({ id, quote }) => ({
      endpoint: `route:${id}`,
      sources: [quote],
    })),
  );
  assert.deepEqual(await search(2), paths.slice(0, 2));
  assert.deepEqual(await search(12), paths);
  const [unlisted] = await search(12, branches[11].id);
  assert.equal(unlisted.relations[0].source.quote, branches[11].quote);

  const extension = await document();
  const scope = (team) =>
    env.source.query(
      'UPDATE kh_document SET team=$2, permissions=$3 WHERE id=$1',
      [extension.id, team, { visibility: 'TEAM' }],
    );
  await scope('billing');
  const middle = 'Target 11 sends accepted work to Review.';
  const finish = 'Review sends the completed work to Final.';
  const prefixOnly = 'HubOther sends unrelated work to Extra.';
  await stageDeclaredRoute(extension, [
    middle,
    `Route: [fanout.target-11|Target-11] -forwards-to-> [fanout.review|Review]\nRoute-Support: ${middle}`,
    finish,
    `Route: [fanout.review|Review] -forwards-to-> [fanout.final|Final]\nRoute-Support: ${finish}`,
    prefixOnly,
    `Route: [fanout.hub-other|HubOther] -forwards-to-> [fanout.extra|Extra]\nRoute-Support: ${prefixOnly}`,
  ]);
  assert.deepEqual(await search(12), paths);
  await scope('ops');
  const expanded = await search(12);
  assert.equal(expanded.length, 6);
  assert.deepEqual(expanded.slice(0, 4), paths.slice(0, 4));
  assert.deepEqual(
    expanded
      .slice(4)
      .map(({ relations }) => relations.map(({ source }) => source?.quote)),
    [
      [branches[11].quote, middle],
      [branches[11].quote, middle, finish],
    ],
  );
  const { documentId, source } = expanded[5].relations[2];
  const proof = await get(`documents/${documentId}/source`, source.reference);
  assert.equal(proof.status, 200);
  assert.equal((await proof.json()).excerpt, finish);
  assert.deepEqual(await search(12), expanded);
  const [prefixPath] = await search(12, 'HubOther');
  assert.equal(prefixPath.relations[0].source.quote, prefixOnly);
  assert.deepEqual(await search(2), paths.slice(0, 2));
  assert.deepEqual(await search(12, 'Hub', 1), paths);
  assert.deepEqual(await search(12, 'Hub', 2), [
    ...paths.slice(0, 5),
    expanded[4],
  ]);
  await scope('billing');
  assert.deepEqual(await search(12), paths);
});

async function withIndexGraph(run) {
  const address = await env.compose('port', 'neo4j', '7687');
  const driver = neo4j.driver(
    `bolt://${address}`,
    neo4j.auth.basic('neo4j', 'index-test-password'),
  );
  try {
    return await run(driver);
  } finally {
    await driver.close();
  }
}

test(
  'directed route verification ignores ineligible branches without hiding ambiguity',
  { timeout: 45000 },
  async () => {
    const { readDirectedRoutes } = load('pipeline/kg/directed-route.reader.js');
    const doc = await document();
    await stageDeclaredRoute(doc, [
      'Origin forwards active work to Destination.',
      'Route: [review.origin|Origin] -forwards-to-> [review.destination|Destination]\nRoute-Support: Origin forwards active work to Destination.',
    ]);
    const [generation] = await heads.active(
      'kg',
      [doc.id],
      [{ documentId: doc.id, version: 1 }],
    );
    const scope = { documentIds: [doc.id], generations: [generation] };
    const from = 'review.origin';
    const to = 'review.destination';
    const params = {
      from,
      to,
      documentId: doc.id,
      generation,
      hidden: randomUUID(),
      stale: randomUUID(),
    };
    await withIndexGraph(async (driver) => {
      await driver.executeQuery(
        `MATCH (source:RouteEntity {id: $from}), (target:RouteEntity {id: $to})
       UNWIND range(1, 1800) AS branch
       CREATE (middle:RouteEntity {id: 'review.branch-' + toString(branch)})
       CREATE (source)-[enter:KB_ROUTE]->(middle)-[exit:KB_ROUTE]->(target)
       SET enter = {documentId: CASE WHEN branch % 3 = 0 THEN $hidden ELSE $documentId END,
         generation: CASE WHEN branch % 3 = 1 THEN $stale ELSE $generation END,
         kind: CASE WHEN branch % 3 = 2 THEN 'archives-to' ELSE 'forwards-to' END},
         exit = properties(enter)`,
        params,
      );
      const args = [from, to, scope, ['forwards-to'], true];
      const read = () => readDirectedRoutes(driver, ...args);
      const [path, ...alternatives] = await read();
      assert.equal(path?.length, 1);
      assert.equal(
        path[0].supportQuote,
        'Origin forwards active work to Destination.',
      );
      assert.deepEqual(alternatives, []);
      await driver.executeQuery(
        `MATCH (source:RouteEntity {id: $from}), (target:RouteEntity {id: $to})
       CREATE (middle:RouteEntity {id: 'review.unsupported'})
       CREATE (source)-[enter:KB_ROUTE]->(middle)-[exit:KB_ROUTE]->(target)
       SET enter = {documentId: $documentId, generation: $generation, kind: 'forwards-to', version: 1},
           exit = properties(enter)`,
        params,
      );
      const ambiguous = await read();
      assert.deepEqual(ambiguous.map((route) => route.length).sort(), [1, 2]);
      assert.equal(
        ambiguous.find((route) => route.length === 2)[0].supportChunkId,
        null,
      );
      assert.deepEqual(
        await readDirectedRoutes(
          driver,
          to,
          from,
          scope,
          ['forwards-to'],
          true,
        ),
        [],
      );
    });
  },
);

test('explicit route HTTP shares graph traversal heads while checking current heads per hop', async (t) => {
  await stageDiscoveryMatrix();
  const active = t.mock.method(heads, 'active');
  let readCount = 0;
  const get = await openRouteHttp(t, true, (routes) => ({
    read(...params) {
      readCount++;
      return routes.read(...params);
    },
  }));
  const search = async () => {
    active.mock.resetCalls();
    readCount = 0;
    const response = await get('graph/search', {
      query: 'Inbox',
      maxHops: 3,
      limit: 12,
    });
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.ok(
      items.some(
        ({ relations }) =>
          relations.length === 3 && relations.every(({ source }) => source),
      ),
    );
    const kgReads = active.mock.calls
      .map(({ arguments: args }) => args)
      .filter(([pipeline]) => pipeline === 'kg');
    const scopeReads = kgReads.filter(([, ids]) => ids.length > 1).length;
    const finalReads = kgReads.filter(([, ids]) => ids.length === 1).length;
    assert.ok(readCount >= 3);
    assert.equal(scopeReads, 3);
    assert.equal(
      finalReads,
      items.flatMap(({ relations }) => relations).filter(({ source }) => source)
        .length,
    );
    return { candidates: readCount, scopeReads, finalReads };
  };
  const first = await search();
  t.diagnostic(JSON.stringify(first));
  assert.deepEqual(await search(), first);
});

async function stageDenseGraphNoise(documents) {
  const version = 1;
  const groups = await Promise.all(
    [
      { kind: 'hidden', documentId: documents.billing.id },
      { kind: 'stale', documentId: documents.intake.id },
      { kind: 'unsupported', documentId: documents.intake.id },
    ].map(async ({ kind, documentId }) => ({
      kind,
      documentId,
      generation:
        kind === 'stale'
          ? randomUUID()
          : (
              await heads.active('kg', [documentId], [{ documentId, version }])
            )[0],
      support: kind === 'unsupported' ? null : 'synthetic-noise',
    })),
  );
  assert.ok(groups.every(({ generation }) => generation));
  return withIndexGraph((driver) =>
    driver.executeQuery(
      `MATCH (hub:RouteEntity {id: 'matrix.relay'})
       UNWIND $groups AS entry
       UNWIND range(1, 500) AS number
       CREATE (source:RouteEntity {id: 'matrix.noise-in-' + entry.kind + '-' + toString(number)})
       CREATE (target:RouteEntity {id: 'matrix.noise-out-' + entry.kind + '-' + toString(number)})
       CREATE (source)-[incoming:KB_ROUTE]->(hub)-[outgoing:KB_ROUTE]->(target)
       SET incoming = {documentId: entry.documentId, generation: entry.generation, kind: 'forwards-to', supportChunkId: entry.support},
           outgoing = properties(incoming)
       RETURN count(incoming) + count(outgoing) AS total`,
      { groups },
    ),
  );
}

test(
  'explicit route HTTP retains verified paths on a dense out-of-scope hub',
  { timeout: 60000 },
  async (t) => {
    const documents = await stageDiscoveryMatrix();
    const get = await openRouteHttp(t);
    const search = async () => {
      const start = performance.now();
      const response = await get('graph/search', {
        query: 'Relay',
        limit: 12,
        maxHops: 3,
      });
      assert.equal(response.status, 200);
      return {
        body: await response.json(),
        ms: Math.round(performance.now() - start),
      };
    };
    const clean = await search();
    assert.ok(clean.body.items.some(({ relations }) => relations.length === 3));
    const { records } = await stageDenseGraphNoise(documents);
    const edges = records[0].get('total').toNumber();
    assert.equal(edges, 3000);
    const samples = [];
    for (let index = 0; index < 12; index++) samples.push(await search());
    const concurrent = (
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          const worker = [];
          for (let index = 0; index < 6; index++) worker.push(await search());
          return worker;
        }),
      )
    ).flat();
    t.diagnostic(
      JSON.stringify({
        edges,
        dense: latency(samples.map(({ ms }) => ms)),
        denseConcurrent: latency(concurrent.map(({ ms }) => ms)),
        complete: [...samples, ...concurrent].filter(({ body }) =>
          body.items.some(({ relations }) => relations.length === 3),
        ).length,
      }),
    );
    for (const { body } of [...samples, ...concurrent])
      assert.deepEqual(body, clean.body);
  },
);

async function stageVisibleHubBranches() {
  const doc = await document();
  await env.source.query(
    'UPDATE kh_document SET team=$2, permissions=$3 WHERE id=$1',
    [doc.id, 'ops', { visibility: 'TEAM' }],
  );
  const chunks = Array.from({ length: 120 }, (_, batch) =>
    Array.from({ length: 25 }, (_, offset) => {
      const index = batch * 25 + offset;
      const direction = index < 1500 ? 'in' : 'out';
      const label = `Spoke-${direction}-${String(index % 1500).padStart(4, '0')}`;
      const spoke = `[matrix.${label.toLowerCase()}|${label}]`;
      const hub = '[matrix.relay|Relay]';
      const edge = direction === 'in' ? [spoke, hub] : [hub, spoke];
      const quote = `Relay records the visible ${label} workflow as accepted.`;
      return `${quote}\n\nRoute: ${edge.join(' -forwards-to-> ')}\nRoute-Support: ${quote}`;
    }).join('\n\n'),
  );
  await stageDeclaredRoute(doc, chunks);
  const { records } = await withIndexGraph((driver) =>
    driver.executeQuery(
      `MATCH ()-[edge:KB_ROUTE {documentId: $documentId}]->()
       WHERE edge.supportChunkId IS NOT NULL AND edge.supportQuote IS NOT NULL
       RETURN count(edge) AS total`,
      { documentId: doc.id },
    ),
  );
  return { id: doc.id, edges: records[0].get('total').toNumber() };
}

async function stageUnrelatedRouteAnchors(driver, documentId, generation) {
  await driver.executeQuery(
    `UNWIND range(1, 12000) AS number
     CREATE (:RouteEntity {id: 'unrelated.origin-' + toString(number)})
       -[:KB_ROUTE {documentId: $documentId, generation: $generation,
         kind: 'forwards-to', supportChunkId: 'fixture', fromAlias: 'origin', toAlias: 'destination'}]->
       (:RouteEntity {id: 'unrelated.destination-' + toString(number)})`,
    { documentId, generation },
  );
}

test('indexed declared seeds keep exact ranking and require a visible active anchor', async () => {
  const documents = await stageDiscoveryMatrix();
  const { readDeclaredNeighborhood } = load(
    'pipeline/kg/declared-neighborhood.reader.js',
  );
  const active = async (documentId) =>
    (await heads.active('kg', [documentId], [{ documentId, version: 1 }]))[0];
  const documentId = documents.intake.id;
  const generation = await active(documentId);
  const hidden = documents.billing.id;
  const base = { documentId, generation, supported: true };
  const edges = [
    {
      ...base,
      from: 'seed.z-exact',
      fromAlias: '中转',
      to: 'seed.first',
      toAlias: 'First',
    },
    {
      ...base,
      from: 'seed.second',
      fromAlias: 'Second',
      to: 'seed.a-partial',
      toAlias: '预备中转站',
    },
    {
      ...base,
      from: 'seed.third',
      fromAlias: 'Third',
      to: 'seed.c-keep',
      toAlias: 'Current',
    },
    {
      ...base,
      documentId: hidden,
      generation: await active(hidden),
      from: 'seed.other',
      fromAlias: 'Other',
      to: 'seed.c-keep',
      toAlias: '中转',
    },
    {
      ...base,
      generation: randomUUID(),
      from: 'seed.stale',
      fromAlias: '中转',
      to: 'seed.c-keep',
      toAlias: 'Current',
    },
    {
      ...base,
      supported: false,
      from: 'seed.c-keep',
      fromAlias: '中转',
      to: 'seed.unverified',
      toAlias: 'Unverified',
    },
  ];
  await withIndexGraph(async (driver) => {
    await driver.executeQuery(
      `UNWIND $edges AS row
       MERGE (source:RouteEntity {id: row.from})
       MERGE (target:RouteEntity {id: row.to})
       CREATE (source)-[:KB_ROUTE {documentId: row.documentId, generation: row.generation,
         kind: 'forwards-to', fromAlias: row.fromAlias, toAlias: row.toAlias,
         supportChunkId: CASE WHEN row.supported THEN 'fixture' END}]->(target)`,
      { edges },
    );
    const scope = { documentIds: [documentId], generations: [generation] };
    const seeds = async (query) =>
      (await readDeclaredNeighborhood(driver, query, 1, scope)).map(
        ({ seedId }) => seedId,
      );
    assert.deepEqual(await seeds('中转'), ['seed.z-exact', 'seed.a-partial']);
    assert.deepEqual(await seeds('seed.c-keep'), ['seed.c-keep']);
    assert.deepEqual(await seeds('seed.unverified'), []);
    assert.deepEqual(await seeds('seed.stale'), []);
  });
});

test(
  'profiles declared neighborhood cold and warm plans on isolated Neo4j',
  {
    skip: process.env.INDEX_TEST_GRAPH_PLAN !== '1',
    timeout: 110000,
  },
  async (t) => {
    const { readDeclaredNeighborhood } = load(
      'pipeline/kg/declared-neighborhood.reader.js',
    );
    const documents = await stageDiscoveryMatrix();
    const { id, edges } = await stageVisibleHubBranches();
    assert.equal(edges, 3000);
    const revisions = [
      ...Object.values(documents)
        .filter((doc) => doc !== documents.billing)
        .map((doc) => doc.id),
      id,
    ].map((documentId) => ({ documentId, version: 1 }));
    const documentIds = revisions.map((entry) => entry.documentId);
    const generations = await heads.active('kg', documentIds, revisions);
    const previousFile = process.env.INDEX_TEST_GRAPH_PLAN_BASELINE;
    const previous =
      previousFile && JSON.parse(await readFile(previousFile, 'utf8'));
    await withIndexGraph(async (driver) => {
      await driver.executeQuery('CALL db.awaitIndexes(30)');
      const measureCase = async (query, hops, unrelatedEdges, count) => {
        const scan = await captureNeighborhood(
          readDeclaredNeighborhood,
          query,
          hops,
          { documentIds, generations },
        );
        const measure = async (statement) => {
          await driver.executeQuery('CALL db.clearQueryCaches()');
          return profileNeighborhood(driver, { ...scan, statement });
        };
        let baseline;
        if (previous && hops === 2) baseline = await measure(previous[hops]);
        const candidate = await measure(scan.statement);
        if (previous && !baseline) baseline = await measure(previous[hops]);
        t.diagnostic(
          JSON.stringify({ query, hops, unrelatedEdges, candidate, baseline }),
        );
        assert.equal(
          candidate.profile.rows?.length,
          count,
          JSON.stringify(candidate.profile),
        );
        if (candidate.warm.rows)
          assert.deepEqual(candidate.warm.rows, candidate.profile.rows);
        if (baseline)
          assert.deepEqual(candidate.profile.rows, baseline.profile.rows);
        return candidate.profile;
      };
      for (const hops of [3, 2, 1]) await measureCase('relay', hops, 0, 6);
      const scope = [{ documentId: id, version: 1 }];
      const [generation] = await heads.active('kg', [id], scope);
      await stageUnrelatedRouteAnchors(driver, id, generation);
      const indexed = await measureCase('relay', 3, 12000, 6);
      assert.equal(indexed.indexes.length, 3);
      await measureCase('matrix.relay', 3, 12000, 6);
      const selective = await measureCase('vault', 3, 12000, 6);
      assert.ok(
        selective.rows.some(
          ({ fromId, toId }) =>
            fromId === 'matrix.inbox' && toId === 'matrix.vault',
        ),
      );
      await measureCase('does-not-exist', 3, 12000, 0);
      for (const index of [
        'kh_route_entity_id_text',
        'kh_route_fromalias_text',
        'kh_route_toalias_text',
      ])
        await driver.executeQuery(`DROP INDEX ${index} IF EXISTS`);
      try {
        const scan = await captureNeighborhood(
          readDeclaredNeighborhood,
          'relay',
          3,
          { documentIds, generations },
        );
        const fallback = await profileNeighborhood(driver, scan);
        assert.equal(fallback.profile.indexes?.length, 0);
        assert.deepEqual(fallback.profile.rows, indexed.rows);
      } finally {
        await driver.executeQuery(
          'CREATE TEXT INDEX kh_route_entity_id_text IF NOT EXISTS FOR (entity:RouteEntity) ON (entity.id)',
        );
        await driver.executeQuery(
          'CREATE TEXT INDEX kh_route_fromalias_text IF NOT EXISTS FOR ()-[edge:KB_ROUTE]-() ON (edge.fromAlias)',
        );
        await driver.executeQuery(
          'CREATE TEXT INDEX kh_route_toalias_text IF NOT EXISTS FOR ()-[edge:KB_ROUTE]-() ON (edge.toAlias)',
        );
        await driver.executeQuery('CALL db.awaitIndexes(30)');
      }
    });
  },
);

test(
  'explicit route HTTP keeps complete chains across a dense visible hub',
  { timeout: 90000 },
  async (t) => {
    const documents = await stageDiscoveryMatrix();
    const get = await openRouteHttp(t);
    const { id: branches, edges } = await stageVisibleHubBranches();
    assert.equal(edges, 3000);
    const expected = ['intake', 'relay', 'vault'].map(
      (id) => documents[id].quote,
    );
    const search = async () => {
      const started = performance.now();
      const response = await get('graph/search', {
        query: 'Relay',
        limit: 12,
        maxHops: 3,
      });
      assert.equal(response.status, 200);
      const { items } = await response.json();
      return { items, ms: Math.round(performance.now() - started) };
    };
    const first = await search();
    for (const { relations } of first.items)
      assert.ok(relations.every(({ source }) => source?.reference));
    const samples = [];
    for (let index = 0; index < 8; index++) samples.push(await search());
    const concurrent = (
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          const worker = [];
          for (let index = 0; index < 4; index++) worker.push(await search());
          return worker;
        }),
      )
    ).flat();
    const hasGold = (items) =>
      items.some(
        ({ relations }) =>
          relations.length === expected.length &&
          relations.every(
            ({ source }, index) => source?.quote === expected[index],
          ),
      );
    t.diagnostic(
      JSON.stringify({
        visibleEdges: edges,
        first: { ms: first.ms, complete: hasGold(first.items) },
        sequential: latency(samples.map(({ ms }) => ms)),
        concurrent: latency(concurrent.map(({ ms }) => ms)),
        complete: [...samples, ...concurrent].filter(({ items }) =>
          hasGold(items),
        ).length,
      }),
    );
    for (const { items } of [...samples, ...concurrent]) {
      assert.ok(hasGold(items), 'Dense search dropped the verified chain');
      assert.equal(items.length, 6);
      assert.deepEqual(items, samples[0].items);
    }
    const branch = samples[0].items
      .flatMap(({ relations }) => relations)
      .find(({ documentId }) => documentId === branches);
    assert.ok(branch?.source, 'Expected a verified load-test branch');
    const original = await get(
      `documents/${branches}/source`,
      branch.source.reference,
    );
    assert.equal(original.status, 200);
    assert.ok((await original.json()).excerpt.includes(branch.source.quote));
  },
);

function summarizeDiscoveryLoad(samples) {
  const outcomes = Object.fromEntries(
    [
      'complete',
      'partial',
      'legacy',
      'httpError',
      'requestError',
      'invalid',
    ].map((outcome) => [outcome, 0]),
  );
  for (const { outcome } of samples) outcomes[outcome]++;
  return {
    ...latency(samples.map(({ ms }) => ms)),
    outcomes,
    byQuery: Object.fromEntries(
      ['Inbox', 'Relay'].map((query) => {
        const matching = samples.filter((sample) => sample.query === query);
        return [
          query,
          {
            count: matching.length,
            complete: matching.filter(({ outcome }) => outcome === 'complete')
              .length,
            legacy: matching.filter(({ outcome }) => outcome === 'legacy')
              .length,
          },
        ];
      }),
    ),
  };
}

async function measureConcurrentDiscovery(concurrency, phaseMs, send) {
  const start = performance.now();
  const samples = [];
  let issued = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (performance.now() < start + phaseMs)
        samples.push(await send(issued++));
    }),
  );
  return { samples, elapsedMs: performance.now() - start };
}

const discoveryLoadMode = process.env.INDEX_TEST_GRAPH_LOAD;

test(
  'explicit route HTTP measures sustained unified discovery load and recovery',
  {
    skip: !['1', 'fixed', 'fixed-child'].includes(discoveryLoadMode),
    timeout: 260000,
  },
  async (t) => {
    const documents = await stageDiscoveryMatrix();
    const { id: branches, edges } = await stageVisibleHubBranches();
    assert.equal(edges, 3000);
    const baseline = await openRouteHttp(t, false);
    const candidate = await openRouteHttp(t);
    const queries = ['Inbox', 'Relay'];
    const params = (query) => ({ query, limit: 12, maxHops: 3 });
    const expected = Object.fromEntries(
      await Promise.all(
        queries.map(async (query) => {
          const response = await baseline('graph/search', params(query));
          assert.equal(response.status, 200);
          return [query, await response.json()];
        }),
      ),
    );
    assert.equal(expected.Inbox.items.length, 1);
    assert.equal(expected.Relay.items.length, 0);
    const chain = ['intake', 'relay', 'vault'].map((key) => documents[key]);
    const visible = new Set([
      ...chain.map(({ id }) => id),
      documents.archive.id,
      branches,
    ]);

    const classify = (body, query, enabled) => {
      if (isDeepStrictEqual(body, expected[query])) return 'legacy';
      if (
        !enabled ||
        body?.query !== query ||
        body.maxHops !== 3 ||
        !Array.isArray(body.items) ||
        body.items.length > 12
      )
        return 'invalid';
      const reviewed = [];
      const legacy = [];
      for (const path of body.items) {
        if (
          !Array.isArray(path?.entities) ||
          !Array.isArray(path.relations) ||
          path.entities.length !== path.relations.length + 1 ||
          path.relations.length < 1 ||
          path.relations.length > 3 ||
          path.relations.some((relation) => !visible.has(relation?.documentId))
        )
          return 'invalid';
        if (path.relations.every(({ source }) => !source)) legacy.push(path);
        else if (
          path.relations.every(
            ({ source, documentVersion }) =>
              source?.quote &&
              source.reference?.contentId &&
              source.reference.generation &&
              source.reference.version === documentVersion,
          )
        )
          reviewed.push(path);
        else return 'invalid';
      }
      if (!isDeepStrictEqual(legacy, expected[query].items) || !reviewed.length)
        return 'invalid';
      return reviewed.some(
        ({ relations }) =>
          relations.length === chain.length &&
          relations.every(
            ({ documentId, source, type }, index) =>
              documentId === chain[index].id &&
              source.quote === chain[index].quote &&
              type === '转发',
          ),
      )
        ? 'complete'
        : 'partial';
    };

    const request = (client, query) => ({
      query,
      ...client.request('graph/search', params(query)),
    });
    const score = ({ body, outcome, ...sample }, enabled) => ({
      ...sample,
      outcome: outcome ?? classify(body, sample.query, enabled),
    });
    const search = async (enabled, query) => {
      const { url, headers } = request(enabled ? candidate : baseline, query);
      return score(await readGraphResponse(url, headers, query), enabled);
    };

    const isolatedClient = discoveryLoadMode === 'fixed-child';
    const fixed = isolatedClient || discoveryLoadMode === 'fixed';
    const phaseMs = isolatedClient ? 15_000 : fixed ? 12_000 : 15_000;
    const cold = await search(true, 'Relay');
    const warm = await search(true, 'Inbox');
    t.diagnostic(
      JSON.stringify({ edges, fixed, isolatedClient, phaseMs, cold, warm }),
    );
    const phases = [];
    const runPhase = async (level, enabled, recovery = false) => {
      const client = enabled ? candidate : baseline;
      const before = client.reviewStats();
      const send = (sequence) => search(enabled, queries[sequence % 2]);
      const durationMs = isolatedClient && recovery ? 30_000 : phaseMs;
      const settings = { rate: level, durationMs, maxInFlight: 96 };
      const {
        samples: raw,
        elapsedMs,
        dispatchLag,
        ...arrivals
      } = isolatedClient
        ? await measureInChild(
            settings,
            queries.map((query) => request(client, query)),
          )
        : fixed
          ? await measureFixedArrival(settings, send)
          : await measureConcurrentDiscovery(level, phaseMs, send);
      const samples = isolatedClient
        ? raw.map((sample) => score(sample, enabled))
        : raw;
      const totals = summarizeDiscoveryLoad(samples);
      const measurement = {
        ...(fixed ? { targetRps: level } : { concurrency: level }),
        enabled,
        ...(recovery ? { recovery } : {}),
        ...(isolatedClient && recovery
          ? {
              recoveryWindows: Array.from({ length: 3 }, (_, index) => {
                const from = index * level * 10;
                const window = samples.filter(
                  ({ sequence }) =>
                    sequence >= from && sequence < from + level * 10,
                );
                const { count, p95, outcomes } = summarizeDiscoveryLoad(window);
                return { count, p95, outcomes };
              }),
            }
          : {}),
        ...totals,
        ...arrivals,
        ...(fixed ? { dispatchLag: latency(dispatchLag) } : {}),
        elapsedMs: Math.round(elapsedMs),
        completePerSecond: Math.round(
          (1000 * totals.outcomes.complete) / elapsedMs,
        ),
        review: Object.fromEntries(
          Object.entries(client.reviewStats()).map(([key, count]) => [
            key,
            count - before[key],
          ]),
        ),
      };
      phases.push(measurement);
      t.diagnostic(JSON.stringify(measurement));
    };
    const levels = isolatedClient
      ? [20, 25, 30, 35]
      : fixed
        ? [20, 35, 45, 60, 90]
        : [4, 8, 16];
    const reverse =
      isolatedClient && process.env.INDEX_TEST_GRAPH_REVERSE === '1';
    for (const [index, level] of levels.entries()) {
      const candidateFirst =
        Boolean(index % 2) !== reverse &&
        !(isolatedClient && level === levels.at(-1));
      for (const enabled of candidateFirst ? [true, false] : [false, true]) {
        await runPhase(level, enabled);
      }
    }

    const drained = performance.now();
    const probes = [];
    let streak = 0;
    for (let index = 0; index < 10 && streak < 3; index++) {
      const result = await search(true, queries[index % 2]);
      probes.push({
        ...result,
        sinceDrainMs: Math.round(performance.now() - drained),
      });
      streak = result.outcome === 'complete' ? streak + 1 : 0;
    }
    t.diagnostic(
      JSON.stringify({
        firstCompleteMs:
          probes.find(({ outcome }) => outcome === 'complete')?.sinceDrainMs ??
          null,
        stableMs: streak === 3 ? probes.at(-1).sinceDrainMs : null,
        probes,
      }),
    );

    if (fixed) await runPhase(levels[0], true, true);

    for (const {
      count,
      outcomes,
      scheduled,
      missedSchedule,
      clientLimit,
    } of phases) {
      assert.ok(count > 0);
      if (fixed) {
        assert.equal(count + missedSchedule + clientLimit, scheduled);
        assert.equal(
          clientLimit,
          0,
          'Load generator capped in-flight requests',
        );
        assert.ok(
          missedSchedule / scheduled <= 0.01,
          'Load generator missed over 1% of scheduled requests',
        );
      }
      assert.equal(
        outcomes.httpError + outcomes.requestError + outcomes.invalid,
        0,
      );
    }
    for (const { outcome } of [cold, warm, ...probes])
      assert.ok(['complete', 'partial', 'legacy'].includes(outcome), outcome);
    assert.equal(
      streak,
      3,
      'Complete proof did not recover after load drained',
    );
  },
);

test('authorized revisions bind each document/version pair before search counts and graph reads', async () => {
  const first = await document();
  const originalSecond = await document();
  // Deliberately prepare different current revisions to detect a cross-product
  // ID/version filter that would incorrectly authorize both documents.
  await env.source.query('UPDATE kh_document SET version=2 WHERE id=$1', [
    originalSecond.id,
  ]);
  const second = await heads.capture(originalSecond.id, 2);
  const ids = [first.id, second.id];
  const correct = [
    { documentId: first.id, version: 1 },
    { documentId: second.id, version: 2 },
  ];
  const swapped = [
    { documentId: first.id, version: 2 },
    { documentId: second.id, version: 1 },
  ];
  for (const pipeline of ['search', 'kg']) {
    await build(pipeline, first, 'AuthorizedFirst');
    await build(pipeline, second, 'AuthorizedSecond');
    const active = await heads.active(pipeline, ids);
    assert.equal(active.length, 2);
    assert.deepEqual(
      new Set(await heads.active(pipeline, ids, correct)),
      new Set(active),
    );
    assert.deepEqual(await heads.active(pipeline, ids, swapped), []);
    assert.deepEqual(await heads.active(pipeline, ids, []), []);
  }
  assert.deepEqual(
    await vector.searchDocuments({
      page: 2,
      pageSize: 1,
      allowedDocumentIds: ids,
      allowedDocumentScope: swapped,
    }),
    { items: [], total: 0, page: 2, pageSize: 1 },
  );
  assert.deepEqual(
    await graph.searchRelated({
      query: 'seed',
      maxHops: 2,
      limit: 10,
      allowedDocumentIds: ids,
      allowedDocumentScope: swapped,
    }),
    [],
  );
});

test('CJK recall requires a generation rebuild for old text and preserves visibility after migration', async () => {
  const { Client } = require('@elastic/elasticsearch');
  const esPort = (await env.compose('port', 'elasticsearch', '9200'))
    .split(':')
    .pop();
  const node = `http://127.0.0.1:${esPort}`;
  const client = new Client({ node });
  const index = `legacy_cjk_${randomUUID()}`;
  const cjk = new VectorIndexService(
    new ConfigService({
      ELASTICSEARCH_NODE: node,
      ELASTICSEARCH_CHUNK_INDEX: index,
      RAG_EMBEDDING_DIMENSIONS: 2,
      RAG_KEYWORD_ANALYZER: 'cjk',
    }),
    heads,
  );
  try {
    await client.indices.create({
      index,
      mappings: {
        properties: {
          generation_id: { type: 'keyword' },
          content: { type: 'text' },
          embedding: {
            type: 'dense_vector',
            dims: 2,
            index: true,
            similarity: 'cosine',
          },
        },
      },
    });
    const current = await document();
    const { DocumentQueryService } = load(
      'documents/document-query.service.js',
    );
    const repository = env.source.getRepository(Document);
    const metadata = new DocumentQueryService(
      repository,
      {},
      new DocumentAccessService(repository),
    );
    const outsider = { id: 'outsider', role: 'MEMBER' };
    await env.source.query(
      `UPDATE kh_document SET permissions='{"visibility":"PRIVATE"}'::jsonb WHERE id=$1`,
      [current.id],
    );
    assert.equal(
      (await metadata.findPublishedByIds([current.id, current.id], admin))
        .length,
      1,
    );
    assert.deepEqual(
      await metadata.findPublishedByIds([current.id], outsider),
      [],
    );
    await env.source.query(
      `UPDATE kh_document SET permissions='{"visibility":"PUBLIC"}'::jsonb WHERE id=$1`,
      [current.id],
    );
    assert.equal(
      (await metadata.findPublishedByIds([current.id], outsider)).length,
      1,
    );
    const legacy = randomUUID();
    await client.index({
      index,
      id: 'legacy',
      refresh: 'wait_for',
      document: {
        generation_id: legacy,
        document_id: current.id,
        document_version: 1,
        chunk_index: 0,
        content: '上传成功后使用 RabbitMQ 和 kh_chunk 建立索引',
        embedding: [1, 0],
      },
    });
    assert.equal(await heads.activate(current, 'rag', legacy), true);
    const input = {
      query: '上传成功',
      topK: 10,
      allowedDocumentIds: [current.id],
    };
    assert.deepEqual(
      await cjk.searchKeywordChunks(input),
      [],
      'adding a multi-field does not backfill existing indexed text',
    );
    const generation = randomUUID();
    await cjk.stageChunks(current.id, generation, [
      {
        id: `${current.id}:v1:c0`,
        documentId: current.id,
        version: 1,
        chunkIndex: 0,
        content: '上传成功后使用 RabbitMQ 和 kh_chunk 建立索引',
        embedding: [1, 0],
      },
    ]);
    assert.deepEqual(
      await cjk.searchKeywordChunks(input),
      [],
      'staged rebuilt chunks remain invisible',
    );
    assert.equal(await heads.activate(current, 'rag', generation), true);
    for (const query of ['上传成功', 'RabbitMQ', 'kh_chunk']) {
      const items = await cjk.searchKeywordChunks({ ...input, query });
      assert.equal(items.length, 1);
      assert.equal(items[0].documentId, current.id);
      assert.equal(items[0].version, 1);
    }
    assert.deepEqual(
      await cjk.searchKeywordChunks({ ...input, allowedDocumentIds: [] }),
      [],
    );
    assert.deepEqual(
      await cjk.searchKeywordChunks({
        ...input,
        allowedDocumentIds: [randomUUID()],
      }),
      [],
    );
    await revisions.updateMetadata(current.id, { title: 'Revised' }, admin);
    assert.deepEqual(
      await metadata.findPublishedByIds([current.id], admin),
      [],
    );
    assert.deepEqual(
      await cjk.searchKeywordChunks(input),
      [],
      'draft revision must hide even a matching rebuilt chunk',
    );
  } finally {
    await cjk.onModuleDestroy();
    await client.close();
  }
});

test('contextual recall indexes source context while returning original evidence only after activation', async () => {
  const esPort = (await env.compose('port', 'elasticsearch', '9200'))
    .split(':')
    .pop();
  const contextual = new VectorIndexService(
    new ConfigService({
      ELASTICSEARCH_NODE: `http://127.0.0.1:${esPort}`,
      ELASTICSEARCH_CHUNK_INDEX: `context_${randomUUID()}`,
      RAG_EMBEDDING_DIMENSIONS: 2,
      RAG_KEYWORD_ANALYZER: 'cjk',
      RAG_RETRIEVAL_CONTEXT: 'title-heading',
    }),
    heads,
  );
  try {
    const current = await document();
    const input = {
      query: '采购申请',
      topK: 10,
      allowedDocumentIds: [current.id],
    };
    const legacy = randomUUID();
    await contextual.stageChunks(current.id, legacy, [
      {
        id: `${current.id}:c0`,
        documentId: current.id,
        version: 1,
        chunkIndex: 0,
        content: '允许窗口为24分钟。',
        embedding: [1, 0],
      },
    ]);
    assert.equal(await heads.activate(current, 'rag', legacy), true);
    assert.deepEqual(await contextual.searchKeywordChunks(input), []);
    const generation = randomUUID();
    await contextual.stageChunks(current.id, generation, [
      {
        id: `${current.id}:c0`,
        documentId: current.id,
        version: 1,
        chunkIndex: 0,
        content: '允许窗口为24分钟。',
        retrievalText:
          '文档：采购申请规则\n章节：采购申请的撤回窗口\n\n允许窗口为24分钟。',
        embedding: [1, 0],
      },
    ]);
    assert.deepEqual(
      await contextual.searchKeywordChunks(input),
      [],
      'staged context cannot be queried',
    );
    assert.equal(await heads.activate(current, 'rag', generation), true);
    const matches = await contextual.searchKeywordChunks(input);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].content, '允许窗口为24分钟。');
    assert.equal('retrievalText' in matches[0], false);
    const vectors = await contextual.searchChunks({
      queryVector: [1, 0],
      topK: 5,
      allowedDocumentIds: [current.id],
    });
    assert.equal(vectors.length, 1);
    assert.equal(vectors[0].content, matches[0].content);
    assert.deepEqual(
      await contextual.searchKeywordChunks({
        ...input,
        allowedDocumentIds: [],
      }),
      [],
    );
    assert.deepEqual(
      await contextual.searchKeywordChunks({
        ...input,
        allowedDocumentIds: [randomUUID()],
      }),
      [],
    );
    await revisions.updateMetadata(current.id, { title: 'New' }, admin);
    assert.deepEqual(
      await contextual.searchKeywordChunks(input),
      [],
      'a draft revision hides enriched chunks too',
    );
  } finally {
    await contextual.onModuleDestroy();
  }
});

for (const [policy, slots] of [
  ['weighted', 2],
  ['body-reserve', 1],
  ['body-reserve', 2],
  ['body-reserve', 3],
]) {
  test(`${policy}/${slots}: body and context matches share active generations and document restrictions`, async () => {
    const esPort = (await env.compose('port', 'elasticsearch', '9200'))
      .split(':')
      .pop();
    const index = new VectorIndexService(
      new ConfigService({
        ELASTICSEARCH_NODE: `http://127.0.0.1:${esPort}`,
        ELASTICSEARCH_CHUNK_INDEX: `policy_${policy}_${randomUUID()}`,
        RAG_EMBEDDING_DIMENSIONS: 2,
        RAG_KEYWORD_ANALYZER: 'cjk',
        RAG_RETRIEVAL_CONTEXT: 'title-heading',
        RAG_KEYWORD_POLICY: policy,
        RAG_KEYWORD_BODY_SLOTS: String(slots),
      }),
      heads,
    );
    try {
      const bodyDoc = await document(),
        contextDoc = await document();
      for (const [doc, body, text] of [
        [
          bodyDoc,
          '退款办理必须先核对单据。',
          '文档：账务规则\n\n退款办理必须先核对单据。',
        ],
        [
          contextDoc,
          '允许窗口为24分钟。',
          '文档：退款办理规则\n章节：撤回窗口\n\n允许窗口为24分钟。',
        ],
      ]) {
        const generation = randomUUID();
        await index.stageChunks(doc.id, generation, [
          {
            id: `${doc.id}:c0`,
            documentId: doc.id,
            version: 1,
            chunkIndex: 0,
            content: body,
            retrievalText: text,
            embedding: [1, 0],
          },
        ]);
        assert.equal(await heads.activate(doc, 'rag', generation), true);
      }
      const query = { query: '退款办理', topK: 10 };
      const both = await index.searchKeywordChunks(query);
      assert.deepEqual(
        new Set(both.map((c) => c.documentId)),
        new Set([bodyDoc.id, contextDoc.id]),
      );
      assert.equal(
        both.find((c) => c.documentId === contextDoc.id).content,
        '允许窗口为24分钟。',
      );
      const bodyOnly = await index.searchKeywordChunks({
        ...query,
        allowedDocumentIds: [bodyDoc.id],
      });
      assert.equal(bodyOnly.length, 1);
      assert.equal(bodyOnly[0].documentId, bodyDoc.id);
      assert.deepEqual(
        await index.searchKeywordChunks({ ...query, allowedDocumentIds: [] }),
        [],
      );
      await revisions.updateMetadata(
        contextDoc.id,
        { title: 'Revised' },
        admin,
      );
      assert.deepEqual(
        (await index.searchKeywordChunks(query)).map((c) => c.documentId),
        [bodyDoc.id],
      );
      assert.deepEqual(
        await index.searchKeywordChunks({ ...query, query: 'zzznomatchzzz' }),
        [],
      );
    } finally {
      await index.onModuleDestroy();
    }
  });
}
