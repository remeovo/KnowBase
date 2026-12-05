const fs = require('node:fs/promises'),
  { randomUUID, createHash } = require('node:crypto'),
  path = require('node:path');
const repo = path.resolve(__dirname, '../../../..');
const { apiRequire, load } = require(
  repo + '/tools/modernization/shadow-runtime.cjs',
);
async function open(corpusFile, env) {
  const corpus = JSON.parse(await fs.readFile(corpusFile));
  const data = {
    ...corpus,
    queries: corpus.cases,
    sourceSha256: createHash('sha256')
      .update(JSON.stringify(corpus))
      .digest('hex'),
    dimensions: 768,
  };
  data.documents = corpus.documents.map((d) => ({
    ...d,
    documentId: randomUUID(),
    contentId: randomUUID(),
    generation: randomUUID(),
  }));
  const { ConfigService } = apiRequire('@nestjs/config'),
    { Client } = apiRequire('@elastic/elasticsearch');
  const suffix = randomUUID().replace(/-/g, ''),
    index = 'kh_m6_test_' + suffix;
  const config = new ConfigService({
    ...env,
    RAG_CHUNK_SIZE: corpus.chunkSize,
    RAG_CHUNK_OVERLAP: corpus.chunkOverlap,
    ELASTICSEARCH_CHUNK_INDEX: index,
    ELASTICSEARCH_DOCUMENT_INDEX: index + '_docs',
    RAG_KEYWORD_ANALYZER: 'cjk',
    RAG_KEYWORD_CONTEXT: 'true',
    RAG_KEYWORD_POLICY: 'body-reserve',
    RAG_KEYWORD_BODY_SLOTS: '2',
  });
  const es = new Client({
    node: env.ELASTICSEARCH_NODE,
    auth: env.ELASTICSEARCH_API_KEY
      ? { apiKey: env.ELASTICSEARCH_API_KEY }
      : undefined,
    maxRetries: 0,
  });
  const docs = data.documents.map((d) => ({
    ...d,
    id: d.documentId,
    version: 1,
    status: 'PUBLISHED',
    tags: [],
    category: null,
    team: null,
  }));
  const active = async (_pipeline, ids) =>
    docs
      .filter((d) => !ids || ids.includes(d.id))
      .map((d) => d.generation);
  const generations = { active };
  const vector = new (load(
    'pipeline/vector-index/vector-index.service.js',
  ).VectorIndexService)(config, generations);
  require('node:assert/strict').equal(
    env.EMBEDDING_PROVIDER || 'ollama',
    'ollama',
    'This fixture only uses free local embeddings',
  );
  const embedding = new (load(
    'pipeline/embedding/embedding.service.js',
  ).EmbeddingService)(config);
  {
    const chunker = new (load(
      'pipeline/chunk/markdown-chunker.service.js',
    ).MarkdownChunkerService)(config);
    for (const d of docs) {
      d.chunks = await chunker.splitStructured(d.text);
      for (const c of d.chunks)
        c.retrievalText = d.title + '\n' + c.content;
      const vectors = await embedding.embedDocuments(
        d.chunks.map((c) => c.retrievalText),
      );
      d.chunks.forEach((c, i) => (c.embedding = vectors[i]));
    }
  }
  const store = load(
    'retrieval/milvus/collection.store.js',
  ).MilvusCollectionStore.connect(
    env.MILVUS_ADDRESS,
    'kb_shadow_' + suffix,
    768,
    embedding.fingerprint,
    env.MILVUS_TOKEN,
  );
  let created = false,
    initialized = false;
  const cleanup = async () => {
    const errors = [];
    for (const close of [
      () => (initialized ? store.drop() : undefined),
      () => store.close(),
      () => (created ? es.indices.delete({ index }) : undefined),
      () => vector.onModuleDestroy(),
      () => es.close(),
    ]) {
      try {
        await close();
      } catch {
        errors.push('test-resource-cleanup-failed');
      }
    }
    if (errors.length) throw new Error(errors.join(','));
  };
  try {
    // Probe test-only index ownership before any embeddings, model calls or writes to existing data.
    await es.indices.create({
      index,
      settings: { number_of_shards: 1, number_of_replicas: 0 },
    });
    created = true;
    // Let the formal schema adapter add every production field to this fresh index.
    await store.initialize();
    initialized = true;
    const snapshots = docs.map((d) => ({
      documentId: d.id,
      version: 1,
      contentId: d.contentId,
      generation: d.generation,
    }));
    for (const d of docs) {
      const { parentSections } = load('pipeline/chunk/parent-sections.js');
      const parents = parentSections(d.id, d.contentId, d.text, d.chunks);
      const chunks = d.chunks.map((c, i) => ({
        id: `${d.id}:v1:c${i}`,
        documentId: d.id,
        version: 1,
        chunkIndex: i,
        content: c.content,
        retrievalText: c.retrievalText,
        embedding: c.embedding,
        metadata: {
          strategy: c.strategy,
          contentHash: c.contentHash,
          headingPath: c.headingPath,
          ranges: c.ranges,
          embeddingFingerprint: embedding.fingerprint,
          parentSection: parents[i],
        },
      }));
      await vector.stageChunks(d.id, d.generation, chunks);
      await store.upsert(
        chunks.map((c) => ({
          documentId: d.id,
          version: 1,
          contentId: d.contentId,
          generation: d.generation,
          chunkIndex: c.chunkIndex,
          physicalId: c.id + ':' + d.generation,
          logicalChunkId: c.id,
          content: c.content,
          contentHash: c.metadata.contentHash,
          embeddingSpaceId: embedding.fingerprint,
          embedding: c.embedding,
        })),
      );
    }
    const docQuery = {
      findVisiblePublishedIds: async () => docs.map((d) => d.id),
      findPublishedByIds: async (ids) =>
        docs.filter((d) => ids.includes(d.id)),
    };
    const routes = {
      current: async () => ({
        name: store.collection,
        backend: 'milvus',
        space_id: embedding.fingerprint,
        dimensions: 768,
      }),
      snapshots: async (ids) =>
        snapshots.filter((s) => !ids || ids.includes(s.documentId)),
    };
    const gateway = new (load(
      'pipeline/semantic-index/rag-index.gateway.js',
    ).RagIndexGateway)(
      vector,
      routes,
      { verifyAll: async () => {} },
      { collection: async () => store },
      embedding,
      { manager: {} },
      {},
    );
    const rag = new (load('rag/rag-query.service.js').RagQueryService)(
      embedding,
      gateway,
      docQuery,
    );
    const rerank = new (load(
      'retrieval/rerank/hybrid-rerank.service.js',
    ).HybridRerankService)(
      new (load('retrieval/rerank/rerank.service.js').RerankService)(),
      new (load('retrieval/rerank/bge-http.service.js').BgeHttpService)(
        config,
      ),
    );
    const hybrid = new (load(
      'search/hybrid-search.service.js',
    ).HybridSearchService)(rag, rerank);
    const retrieval = new (load(
      'answer/answer-retrieval.service.js',
    ).AnswerRetrievalService)(
      hybrid,
      { search: async () => ({ items: [] }) },
      new (load('answer/graph-intent.service.js').GraphIntentService)(),
    );
    const prompts = new (load(
      'answer/answer-prompt.service.js',
    ).AnswerPromptService)();
    const parent = new (load(
      'answer/answer-parent-context.service.js',
    ).AnswerParentContextService)(
      new (load('answer/answer-context.service.js').AnswerContextService)(
        prompts,
      ),
      new (load(
        'rag/parent-context/parent-context-source.service.js',
      ).ParentContextSourceService)(docQuery, generations, vector),
    );
    const user = {
      id: randomUUID(),
      role: 'ADMIN',
      username: 'test',
      displayName: 'test',
      team: null,
    };
    return {
      data,
      docs,
      retrieval,
      parent,
      prompts,
      user,
      cleanup,
      index,
      collection: store.collection,
    };
  } catch (e) {
    await cleanup().catch(() => {});
    throw e;
  }
}
module.exports = { open };
