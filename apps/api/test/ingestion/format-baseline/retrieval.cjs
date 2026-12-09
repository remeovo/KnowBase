const assert = require("node:assert/strict");
const { Client } = require("@elastic/elasticsearch");
const { ConfigService } = require("@nestjs/config");
const { load } = require("../runtime.cjs");

function retrievalRuntime(port, embeddingRevision, bgeUrl, profile = {}) {
  const client = new Client({ node: "http://127.0.0.1:" + port });
  const dimensions = profile.dimensions ?? 768;
  const config = new ConfigService({
    EMBEDDING_PROVIDER: "ollama",
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    OLLAMA_EMBEDDING_MODEL: profile.model ?? "nomic-embed-text:latest",
    EMBEDDING_MODEL_REVISION: embeddingRevision,
    RAG_EMBEDDING_DIMENSIONS: dimensions,
    EMBEDDING_DOCUMENT_PREFIX: profile.documentPrefix ?? "",
    EMBEDDING_QUERY_PREFIX: profile.queryPrefix ?? "",
    RAG_RERANKER: bgeUrl ? "bge" : "rule",
    ...(bgeUrl ? { BGE_RERANK_URL: bgeUrl } : {}),
  });
  const { EmbeddingService } = load("pipeline/embedding/embedding.service.js");
  const { MarkdownChunkerService } = load(
    "pipeline/chunk/markdown-chunker.service.js",
  );
  const { WorksheetChunksService } = load(
    "pipeline/chunk/worksheet-chunks.service.js",
  );
  const { RagChunkTextService } = load(
    "pipeline/chunk/rag-chunk-text.service.js",
  );
  const { ElasticsearchSchema } = load(
    "pipeline/vector-index/elasticsearch-schema.js",
  );
  const { ElasticsearchGenerationWriter } = load(
    "pipeline/vector-index/elasticsearch-generation.writer.js",
  );
  const { ElasticsearchChunkReader } = load(
    "pipeline/vector-index/elasticsearch-chunk.reader.js",
  );
  const { RagQueryService } = load("rag/rag-query.service.js");
  const { HybridSearchService } = load("search/hybrid-search.service.js");
  const { HybridRerankService } = load(
    "retrieval/rerank/hybrid-rerank.service.js",
  );
  const { RerankService } = load("retrieval/rerank/rerank.service.js");
  const { BgeHttpService } = load("retrieval/rerank/bge-http.service.js");
  const { AnswerTelemetry, withAnswerTelemetry } = load(
    "observability/answer-telemetry.js",
  );

  const embedding = new EmbeddingService(config);
  const chunker = new MarkdownChunkerService(config);
  const contextual = new RagChunkTextService(chunker, config);
  const schema = new ElasticsearchSchema(
    client,
    "format_documents",
    "format_chunks",
    dimensions,
  );
  const writer = new ElasticsearchGenerationWriter(
    client,
    "format_documents",
    "format_chunks",
    schema,
  );
  const docs = new Map();
  const staged = new Set();
  const reader = new ElasticsearchChunkReader(
    client,
    "format_chunks",
    schema,
    profile.generations ?? {
      active: async () => [...docs.values()].map((doc) => doc.generation),
    },
    "cjk",
    true,
    "body-reserve",
    2,
  );
  const query = new RagQueryService(
    embedding,
    {
      searchChunks: (input) => reader.semantic(input),
      searchKeywordChunks: (input) => reader.keyword(input),
    },
    profile.documentQuery ?? {
      findPublishedByIds: async (ids) =>
        ids.map((id) => docs.get(id)).filter(Boolean),
    },
  );
  let recall;
  const trace = (route) => async (input, user) => {
    const result = await query.recall(input, route, user);
    recall[route] = result.items.map((item) => ({
      caseId: docs.get(item.documentId).caseId,
      chunkIndex: item.chunkIndex,
    }));
    return result;
  };
  const hybrid = new HybridSearchService(
    profile.trace
      ? { search: trace("semantic"), searchKeywordChunks: trace("keyword") }
      : query,
    new HybridRerankService(new RerankService(), new BgeHttpService(config)),
  );

  async function indexChunks(doc, chunks) {
    if (!chunks.length) return [];
    const vectors = await embedding.embedDocuments(
      chunks.map((chunk) => chunk.retrievalText),
    );
    staged.add(doc.generation);
    await writer.stageChunks(
      doc.id,
      doc.generation,
      chunks.map((chunk, i) => ({
        id: `${doc.id}:v${doc.version}:c${i}`,
        documentId: doc.id,
        version: doc.version,
        chunkIndex: i,
        content: chunk.content,
        retrievalText: chunk.retrievalText,
        embedding: vectors[i],
        metadata: {
          ranges: chunk.ranges,
          ...(chunk.worksheet ? { worksheet: chunk.worksheet } : {}),
          headingPath: chunk.headingPath,
          contentHash: chunk.contentHash,
        },
      })),
    );
    for (const [i, chunk] of chunks.entries()) {
      const saved = await reader.sourceEvidence(
        doc.id,
        doc.version,
        doc.generation,
        i,
      );
      assert.equal(saved?.content, chunk.content);
      assert.deepEqual(saved.worksheet, chunk.worksheet);
      assert.deepEqual(saved.ranges, JSON.parse(JSON.stringify(chunk.ranges)));
    }
    docs.set(doc.id, doc);
    return chunks;
  }
  return {
    client,
    sourceEvidence: reader.sourceEvidence.bind(reader),
    indexChunks,
    async index(doc, stored, evidenceStore) {
      const worksheetChunks = new WorksheetChunksService(
        evidenceStore,
        chunker,
      );
      const body = await chunker.splitStructured(
        stored.markdown,
        stored.sections,
      );
      const worksheets = await worksheetChunks.forContent(
        doc.id,
        doc.contentId,
        doc.fileName,
      );
      return indexChunks(
        doc,
        contextual.forChunks([...body, ...worksheets], doc.title),
      );
    },
    async search(question, topK, user) {
      recall = {};
      let rerank;
      const telemetry = new AnswerTelemetry((event) => {
        if (event.event === "rag.answer.rerank")
          rerank = { path: event.path, reason: event.reason };
      });
      const { items } = await withAnswerTelemetry(telemetry, () =>
        hybrid.search({ query: question, topK }, user),
      );
      const checkedItems = await Promise.all(
        items.map(async (item) => {
          const ref = item.sourceReference;
          const evidence = await reader.sourceEvidence(
            item.documentId,
            ref.version,
            ref.generation,
            ref.chunkIndex,
          );
          assert.equal(evidence?.content, item.content);
          return {
            ...item,
            ranges: evidence.ranges,
            ...(evidence.worksheet ? { worksheet: evidence.worksheet } : {}),
            caseId: docs.get(item.documentId).caseId,
          };
        }),
      );
      return {
        items: checkedItems,
        rerank,
        ...(profile.trace ? { recall } : {}),
      };
    },
    async cleanup() {
      for (const generation of staged) {
        await writer.discardGeneration("rag", generation);
      }
      if (await client.indices.exists({ index: "format_chunks" }))
        assert.equal((await client.count({ index: "format_chunks" })).count, 0);
    },
  };
}
module.exports = { retrievalRuntime };
