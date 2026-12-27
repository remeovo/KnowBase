require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { BadGatewayException, ValidationPipe } = require('@nestjs/common');
const { AsyncLocalStorage } = require('node:async_hooks');
const path = require('node:path');
const { FaultControl } = require('../ingestion/resilience/fault-control.cjs');
const { vector, graphFixture, answerFixture } = require('./model-fixtures.cjs');
const root = path.resolve(__dirname, '../../../..');
const apiBuild = process.env.RECOVERY_TEST_API_BUILD || path.join(root, 'apps/api/dist/src');
const load = (file) => require(path.join(apiBuild, file));

async function bootstrap() {
  if (!process.send) throw Error('Lifecycle test app requires private IPC');
  // All model adapters below are replaced before workers start. Fail closed if
  // an unconfigured model or telemetry path attempts an HTTP fetch.
  let outboundFetches = 0;
  globalThis.fetch = async () => {
    outboundFetches++;
    throw Error('External fetch is forbidden in lifecycle tests');
  };
  const app = await NestFactory.create(load('app.module.js').AppModule);
  const control = new FaultControl((message) => process.send?.(message));
  const scope = new AsyncLocalStorage();
  const traces = [];
  const service = (file, name) => app.get(load('modules/' + file)[name]);
  const github = service('documents/github/github-markdown-client.js', 'GitHubMarkdownClient');
  let githubSnapshot;
  let githubBlobs;
  let githubDownloads = 0;
  github.snapshot = async () => {
    if (!githubSnapshot || githubSnapshot.failure) throw new BadGatewayException('Fixture listing failed');
    return githubSnapshot;
  };
  github.markdown = async (_repository, blob) => {
    githubDownloads++;
    if (!githubBlobs?.[blob]) throw Error('Unexpected GitHub fixture blob');
    return githubBlobs[blob];
  };
  const modelCounters = { embeddedTexts: 0, graphExtractions: 0 };
  const embedding = service(
    'pipeline/embedding/embedding.service.js',
    'EmbeddingService',
  );
  embedding.embeddings = {
    embedDocuments: async (texts) => {
      modelCounters.embeddedTexts += texts.length;
      return texts.map(vector);
    },
  };
  embedding.queryProvider = { embedQuery: async () => vector() };
  embedding.fingerprint = require('node:crypto')
    .createHash('sha256')
    .update('lifecycle-deterministic-768-v1')
    .digest('hex');
  app.get('GRAPH_EXTRACTION_PROVIDER').extract = async (text) => {
    modelCounters.graphExtractions++;
    return graphFixture(text);
  };
  const answer = service('answer/answer.service.js', 'AnswerService');
  const runAnswer = answer.answer.bind(answer);
  answer.answer = async (query, user, ...args) => {
    const trace = {
      question: query.question,
      userId: user.id,
      recalls: [],
      graphResults: [],
      models: [],
    };
    traces.push(trace);
    return scope.run(trace, () => runAnswer(query, user, ...args));
  };
  const retrieval = service(
    'answer/answer-retrieval.service.js',
    'AnswerRetrievalService',
  );
  const retrieve = retrieval.retrieve.bind(retrieval);
  retrieval.retrieve = async (...args) => {
    await control.hit('answer.retrieve.before', scope.getStore()?.question);
    return retrieve(...args);
  };
  const rag = service('rag/rag-query.service.js', 'RagQueryService');
  const recall = rag.recall.bind(rag);
  rag.recall = async (...args) => {
    const result = await recall(...args);
    scope.getStore()?.recalls.push(result);
    return result;
  };
  const graph = service(
    'graph/knowledge-graph-query.service.js',
    'KnowledgeGraphQueryService',
  );
  const searchGraph = graph.search.bind(graph);
  graph.search = async (...args) => {
    const result = await searchGraph(...args);
    scope.getStore()?.graphResults.push(result);
    return result;
  };
  const sourceAccess = service(
    'answer/answer-source-access.service.js',
    'AnswerSourceAccessService',
  );
  const watch = sourceAccess.watch.bind(sourceAccess);
  sourceAccess.watch = async (...args) => {
    await control.hit('answer.access.before', scope.getStore()?.question);
    return watch(...args);
  };
  const generation = service(
    'answer/answer-generation.service.js',
    'AnswerGenerationService',
  );
  const generate = generation.generate.bind(generation);
  generation.generate = async (prompt, items) => {
    const trace = scope.getStore();
    if (!trace) throw Error('Missing lifecycle answer scope');
    trace.selected = items;
    return generate(prompt, items);
  };
  app.get('CHAT_MODEL_PROVIDER').modelName = 'lifecycle-deterministic-fixture';
  app.get('CHAT_MODEL_PROVIDER').generate = async (prompt) => {
    if (prompt.startsWith('根据下面的原文摘录撰写中文主题知识页草稿。')) {
      const { sources } = JSON.parse(prompt.split('\n').at(-1));
      return JSON.stringify(sources.map(({ id, text }) => ({
        heading: `来源 ${id}`,
        text,
        citations: [id],
      })));
    }
    const trace = scope.getStore();
    if (!trace) throw Error('Unexpected model invocation');
    if(prompt.startsWith('分析知识库问题')) return JSON.stringify({query:trace.question,clarification:null,requirements:[trace.question]});
    if(prompt.startsWith('判断证据能否覆盖')) {
      const input=JSON.parse(prompt.split('\n').at(-1));
      return JSON.stringify({items:[{requirement:1,status:'supported',evidence:[{sourceId:'S1',quote:input.sources[0].content}]}]});
    }
    if(prompt.startsWith('检查回答是否有据且完整')) return JSON.stringify({supported:true,missing:[]});
    if (prompt.startsWith('你是知识库检索查询改写器')) return '{"query":null}';
    trace.models.push({ prompt, items: trace.selected });
    return answerFixture(trace.selected);
  };
  const vectorIndex = service(
    'pipeline/vector-index/vector-index.service.js',
    'VectorIndexService',
  );
  const parentChunks = vectorIndex.parentChunks.bind(vectorIndex);
  vectorIndex.parentChunks = async (...args) => {
    const result = await parentChunks(...args);
    await control.hit('answer.parent.after', args[0]);
    return result;
  };
  const ragGateway = service(
    'pipeline/semantic-index/rag-index.gateway.js',
    'RagIndexGateway',
  );
  for (const [method, point] of [
    ['searchChunks', 'vector.semantic.after'],
    ['searchKeywordChunks', 'vector.keyword.after'],
  ]) {
    const original = ragGateway[method].bind(ragGateway);
    ragGateway[method] = async (...args) => {
      const result = await original(...args);
      for (const id of new Set(result.map((x) => x.documentId)))
        await control.hit(point, id);
      return result;
    };
  }
  const heads = service(
    'indexing/index-generation.store.js',
    'IndexGenerationStore',
  );
  const documents = service(
    'documents/document-query.service.js',
    'DocumentQueryService',
  );
  const visibleIds = documents.findVisiblePublishedIds.bind(documents);
  documents.findVisiblePublishedIds = async (...args) => {
    const ids = await visibleIds(...args);
    for (const id of ids) await control.hit('visibility.after', id);
    return ids;
  };
  if (documents.findVisiblePublishedScope) {
    const visibleScope = documents.findVisiblePublishedScope.bind(documents);
    documents.findVisiblePublishedScope = async (...args) => {
      const scope = await visibleScope(...args);
      for (const item of scope)
        await control.hit('visibility.after', item.documentId);
      for (const item of scope)
        await control.hit('scope.after', item.documentId);
      return scope;
    };
  }
  const graphIndex = service(
    'pipeline/kg/graph-index.service.js',
    'GraphIndexService',
  );
  const stageGraph = graphIndex.stageDocument.bind(graphIndex);
  graphIndex.stageDocument = async (...args) => {
    await control.hit('graph.stage.before', args[0]);
    return stageGraph(...args);
  };
  const activate = heads.activate.bind(heads);
  heads.activate = async (document, pipeline, ...args) => {
    await control.hit('activate.' + pipeline + '.before', document.id);
    return activate(document, pipeline, ...args);
  };
  process.on('message', async (message) => {
    try {
      if (message.command === 'parent-context-probe') {
        const result =
          await require('../parent-context/lifecycle-probe.cjs').parentContextProbe(
            app,
            load,
            message,
          );
        process.send?.({ requestId: message.requestId, result });
        return;
      }
      if (message.command === 'github-snapshot') {
        githubSnapshot = message.snapshot;
        githubBlobs = message.blobs;
      } else if (message.command === 'arm') control.arm(message.rule);
      else if (message.command === 'release') control.release(message.ruleId);
      else if (message.command !== 'stats')
        throw Error('Unknown lifecycle command');
      process.send?.({
        requestId: message.requestId,
        result: {
          traces,
          counts: control.counts,
          waiting: [...control.waiting.keys()],
          outboundFetches,
          modelCounters,
          githubDownloads,
        },
      });
    } catch (error) {
      process.send?.({ requestId: message.requestId, error: error.message });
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
  if (process.env.LIFECYCLE_MANAGED_VECTOR === 'true') {
    const source = app.get(require('typeorm').DataSource);
    const [admin] = await source.query(
      "SELECT id FROM kh_user WHERE role='ADMIN' AND active LIMIT 1",
    );
    const switches = service(
      'pipeline/semantic-index/vector-switch.service.js',
      'VectorSwitchService',
    );
    if (process.env.RECOVERY_REBUILD_VECTOR === 'true') {
      await require('../ingestion/recovery/vector-restore.cjs').restoreVector(service, source);
    } else if (process.env.RECOVERY_KEEP_VECTOR_ROUTE !== 'true') {
      const target = await switches.prepare(admin.id);
      await switches.switch(admin.id, target.name, 'milvus');
    }
  }
  await app.listen(process.env.PORT, '127.0.0.1');
}
bootstrap().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
