require('reflect-metadata');
const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const path = require('node:path');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { ConfigService } = require('@nestjs/config');
const { DataSource } = require('typeorm');
const { originalEvidence } = require('./evidence.cjs');
const { boundedGraph } = require('./holdout-graph.cjs');
const { prepareEndpointProbe } = require('./endpoint-probe.cjs');
const {
  prepareBalancedEndpointProbe,
} = require('./balanced-endpoint-probe.cjs');
const { observeDirectedRead } = require('./directed-read-observation.cjs');
const { restoreMissingHop } = require('./oracle-context-control.cjs');
const { observeCacheIdentity } = require('./cache-identity-probe.cjs');
const { CURATED_KINDS } = require('./public-curated-fixture.cjs');
const {
  createReviewRegister,
  evidenceReader,
  selectScope,
} = require('./public-curated-scope.cjs');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');

function sourceReader(app) {
  const get = (file, name) => app.get(load(file)[name]);
  const documents = get(
    'documents/document-query.service.js',
    'DocumentQueryService',
  );
  const generations = get(
    'indexing/index-generation.store.js',
    'IndexGenerationStore',
  );
  const graph = get('pipeline/kg/graph-index.service.js', 'GraphIndexService');
  const vector = get(
    'pipeline/vector-index/vector-index.service.js',
    'VectorIndexService',
  );
  const source = get(
    'rag/parent-context/parent-context-source.service.js',
    'ParentContextSourceService',
  );
  return async (edge, user) => {
    const { documentId, documentVersion: version, chunkId } = edge;
    const prefix = `${documentId}:v${version}:c`;
    if (!Number.isSafeInteger(version) || !chunkId.startsWith(prefix))
      return null;
    const match = /^(\d+):([0-9a-f-]+)$/iu.exec(chunkId.slice(prefix.length));
    if (!match) return null;
    const chunkIndex = Number(match[1]);
    const graphGeneration = match[2];
    if (!Number.isSafeInteger(chunkIndex)) return null;
    const [document] = await documents.findPublishedByIds([documentId], user);
    if (!document?.contentId || document.version !== version) return null;
    const scope = [{ documentId, version }];
    const [activeGraph, [generation]] = await Promise.all([
      generations.active('kg', [documentId], scope),
      generations.active('rag', [documentId], scope),
    ]);
    if (!activeGraph.includes(graphGeneration) || !generation) return null;
    const [indexed, graphText] = await Promise.all([
      vector.sourceEvidence(documentId, version, generation, chunkIndex),
      graph.driver.executeQuery(
        'MATCH (chunk:DocumentChunk {id:$chunkId, documentId:$documentId, generationId:$graphGeneration}) RETURN chunk.content AS content',
        { chunkId, documentId, graphGeneration },
        { routing: 'READ' },
      ),
    ]);
    if (
      !indexed?.content ||
      graphText.records.length !== 1 ||
      graphText.records[0].get('content') !== indexed.content
    )
      return null;
    const item = {
      documentId,
      documentVersion: version,
      chunkIndex,
      chunkId: `${documentId}:v${version}:c${chunkIndex}:${generation}`,
      sourceReference: {
        version,
        generation,
        chunkIndex,
        contentId: document.contentId,
      },
      title: document.title,
      category: document.category ?? null,
      team: document.team ?? null,
      content: indexed.content,
      sources: ['semantic'],
      tags: [],
      score: 0,
      rerankScore: 0,
      keywordScore: null,
      semanticScore: null,
    };
    await source.validate(item, user);
    if (
      !(await generations.active('kg', [documentId], scope)).includes(
        graphGeneration,
      )
    )
      return null;
    return item;
  };
}

async function bootstrap() {
  assert.ok(process.send, 'Graph probe requires private IPC');
  const originalFetch = globalThis.fetch;
  const budget =
    process.env.M8_BOUNDED_GRAPH === 'true' ? boundedGraph() : null;
  const allowed = new Set(['http://127.0.0.1:11434', 'http://127.0.0.1:18081']);
  if (process.env.CHAT_MODEL_PROVIDER === 'litellm') {
    const gateway = new URL(process.env.LITELLM_BASE_URL);
    assert.equal(gateway.hostname, '127.0.0.1');
    allowed.add(gateway.origin);
  }
  globalThis.fetch = (input, options) => {
    const address = new URL(
      typeof input === 'string' || input instanceof URL ? input : input.url,
    );
    assert.ok(
      allowed.has(address.origin),
      'Only local embedding, graph extraction and reranking are allowed',
    );
    const bounded =
      budget &&
      address.origin === 'http://127.0.0.1:11434' &&
      address.pathname === '/api/chat';
    return originalFetch(input, bounded ? budget.request(options) : options);
  };
  const entry = path.resolve(__dirname, '../../dist/src/app.module.js');
  const app = await NestFactory.create(require(entry).AppModule);
  if (process.env.M8_RECALL_ONLY === 'true') {
    const { KgPipelineConsumer } = load('pipeline/kg/kg-pipeline.consumer.js');
    app.get(KgPipelineConsumer).consume = async () => {};
  }
  if (budget) {
    const { GraphExtractionParseError } = load(
      'pipeline/kg/graph-extractor.types.js',
    );
    budget.wrap(
      app.get('GRAPH_EXTRACTION_PROVIDER'),
      GraphExtractionParseError,
    );
  }
  const get = (file, name) => app.get(load(file)[name]);
  const retrieval = get(
    'answer/answer-retrieval.service.js',
    'AnswerRetrievalService',
  );
  const cacheIdentity =
    process.env.M8_CACHE_IDENTITY_PROBE === 'true'
      ? observeCacheIdentity(
          get(
            'ingestion/artifacts/chunk-artifact.store.js',
            'ChunkArtifactStore',
          ),
          get('pipeline/rag/rag-pipeline.service.js', 'RagPipelineService'),
          get('pipeline/kg/kg-pipeline.service.js', 'KgPipelineService'),
        )
      : null;
  const context = get(
    'answer/answer-parent-context.service.js',
    'AnswerParentContextService',
  );
  const contextBuilder = get(
    'answer/answer-context.service.js',
    'AnswerContextService',
  );
  const sourceValidation = get(
    'rag/parent-context/parent-context-source.service.js',
    'ParentContextSourceService',
  );
  const naturalPilot = process.env.M8_NATURAL_ROUTES === 'true';
  const curatedPilot = process.env.M8_CURATED_ROUTE_PROBE === 'true';
  const reviewedPilot =
    curatedPilot && process.env.M8_CURATED_SCOPE_PROBE === 'true';
  const reviewScope = new AsyncLocalStorage();
  let reviewRegister;
  const endpointOnly = process.env.M8_ENDPOINT_PROBE === 'true';
  const balanced =
    process.env.M8_BALANCED_ENDPOINT_PROBE === 'true'
      ? prepareBalancedEndpointProbe(
          contextBuilder,
          get('search/hybrid-search.service.js', 'HybridSearchService'),
          sourceValidation.validate.bind(sourceValidation),
          load('graph/directed-route-evidence.service.js').routeEndpoints,
        )
      : null;
  const endpoint =
    endpointOnly || naturalPilot
      ? prepareEndpointProbe(
          contextBuilder,
          get('search/hybrid-search.service.js', 'HybridSearchService'),
          sourceValidation.validate.bind(sourceValidation),
        )
      : null;
  if (naturalPilot || curatedPilot) {
    const graph = get(
      'pipeline/kg/graph-index.service.js',
      'GraphIndexService',
    );
    const readRoutes = graph.directedRoutes.bind(graph);
    const kinds = curatedPilot
      ? CURATED_KINDS
      : load('pipeline/kg/natural-route-facts.js').NATURAL_ROUTE_KINDS;
    graph.directedRoutes = reviewedPilot
      ? evidenceReader(
          readRoutes,
          () => reviewScope.getStore(),
          () => reviewRegister,
        )
      : (from, to, scope, options) =>
          readRoutes(from, to, scope, { ...options, kinds });
  }
  const query = get(
    'graph/knowledge-graph-query.service.js',
    'KnowledgeGraphQueryService',
  );
  const source = app.get(DataSource);
  const read = sourceReader(app);
  const routeEvidence = get(
    'graph/directed-route-evidence.service.js',
    'DirectedRouteEvidenceService',
  );
  const { AnswerDirectedContextService } = load(
    'answer/answer-directed-context.service.js',
  );
  const directed = new AnswerDirectedContextService(
    new ConfigService({ RAG_DIRECTED_ROUTE_EVIDENCE: 'true' }),
    routeEvidence,
    contextBuilder,
  );
  const routeScope = new AsyncLocalStorage();
  const useDirected = process.env.M8_DIRECTED_PROBE === 'true';
  if (useDirected) {
    const readRoute = routeEvidence.read.bind(routeEvidence);
    routeEvidence.read = (question, user, signal) =>
      observeDirectedRead(routeScope.getStore(), signal, () =>
        readRoute(question, user, signal),
      );
  }
  const scope = new AsyncLocalStorage();
  const search = query.search.bind(query);
  query.search = async (...args) => {
    const result = await search(...args);
    scope.getStore()?.push(...result.items);
    return result;
  };
  process.on('message', async (message) => {
    const { requestId, username, question, topK, exerciseMissingHop } = message;
    try {
      if (message.cacheSnapshot === true) {
        assert.ok(cacheIdentity, 'Cache identity probe is disabled');
        process.send({ requestId, result: cacheIdentity() });
        return;
      }
      if (message.reviewedEvidenceRegister !== undefined) {
        assert.ok(
          reviewedPilot && !reviewRegister,
          'Reviewed evidence registration is not available',
        );
        reviewRegister = createReviewRegister(message.reviewedEvidenceRegister);
        process.send({ requestId, result: { bound: reviewRegister.size } });
        return;
      }
      assert.ok(
        ['acceptance-reader', 'acceptance-outsider'].includes(username),
      );
      const [user] = await source.query(
        'SELECT id, username, role, team FROM kh_user WHERE username=$1 AND active',
        [username],
      );
      assert.ok(user);
      const began = performance.now();
      const paths = [];
      const result = await scope.run(paths, () =>
        retrieval.retrieve(question, topK, user),
      );
      const baseline = await context.build(question, result.items, user);
      const baselineMs = performance.now() - began;
      const routeObservation = { proved: [], failure: null };
      const textStarted = performance.now();
      const paired = balanced ? await balanced(question, baseline, user) : null;
      const textExtraMs = performance.now() - textStarted;
      const candidateStarted = performance.now();
      const reviewProfile = reviewedPilot
        ? selectScope(
            question,
            load('graph/directed-route-evidence.service.js').routeEndpoints,
          )
        : null;
      const candidate =
        paired && !curatedPilot
          ? paired.candidate
          : endpointOnly
            ? await endpoint(question, baseline, user)
            : useDirected
              ? await reviewScope.run(reviewProfile, () =>
                  routeScope.run(routeObservation, () =>
                    directed.supplement(question, baseline, user),
                  ),
                )
              : contextBuilder.supplement(
                  question,
                  baseline,
                  await originalEvidence(paths, baseline.items, (edge) =>
                    read(edge, user),
                  ),
                );
      const extraMs =
        paired && !curatedPilot
          ? textExtraMs
          : performance.now() - candidateStarted;
      const proved = routeObservation.proved;
      let textCandidate = baseline;
      let textFailure = false;
      if (naturalPilot && endpoint) {
        try {
          textCandidate = await endpoint(question, baseline, user);
        } catch {
          textFailure = true;
        }
      }
      const missingHop = exerciseMissingHop
        ? await restoreMissingHop(
            question,
            baseline,
            proved,
            user,
            contextBuilder,
            directed,
          )
        : null;
      process.send({
        requestId,
        result: {
          paths,
          baseline,
          candidate,
          proved,
          baselineMs,
          extraMs,
          ...(paired && {
            textRequests: paired.requests,
            textFailure: !!paired.failure,
          }),
          ...(paired &&
            curatedPilot && {
              textCandidate: paired.candidate,
              textExtraMs,
            }),
          ...(reviewedPilot && { reviewProfile }),
          ...(naturalPilot && { textCandidate, textFailure }),
          ...(useDirected && {
            routeReadFailure: routeObservation.failure,
            routeTimeoutSource: routeObservation.timeoutSource,
          }),
          ...(missingHop && { missingHop }),
          ...(budget && { graphBudget: budget.snapshot() }),
        },
      });
    } catch (error) {
      process.send({ requestId, error: error.message });
    }
  });
  app.enableShutdownHooks();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.listen(Number(process.env.PORT), '127.0.0.1');
}
bootstrap().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
