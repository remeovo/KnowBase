const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const path = require('node:path');
const {
  ShadowTestEnvironment,
  root,
} = require('../milvus-shadow/environment.cjs');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
class VectorEnvironment extends ShadowTestEnvironment {
  project = `knowbase-m2-${process.pid}`;
  async compose(...args) {
    const { stdout } = await promisify(execFile)(
      'docker',
      [
        'compose',
        '-p',
        this.project,
        '-f',
        path.join(root, 'deploy/docker-compose.milvus-shadow-test.yml'),
        '-f',
        path.join(root, 'deploy/docker-compose.vector-migration-test.yml'),
        ...args,
      ],
      { timeout: 180000 },
    );
    return stdout.trim();
  }
  async start() {
    const endpoints = await super.start();
    return {
      ...endpoints,
      brokerUrl: `amqp://migration_test:migration_test@127.0.0.1:${await this.port('rabbitmq', 5672)}`,
    };
  }
}
async function runtime(endpoints, spaceId, dimensions = 2) {
  const { DataSource } = apiRequire('typeorm'),
    { ConfigService } = apiRequire('@nestjs/config');
  const { Document } = load('documents/entities/document.entity.js'),
    { User } = load('users/entities/user.entity.js');
  const source = await new DataSource({
    type: 'postgres',
    url: endpoints.postgresUrl,
    entities: [Document, User],
  }).initialize();
  const config = new ConfigService({
    ELASTICSEARCH_NODE: endpoints.esNode,
    ELASTICSEARCH_CHUNK_INDEX: 'migration_chunks',
    ELASTICSEARCH_DOCUMENT_INDEX: 'migration_documents',
    RAG_EMBEDDING_DIMENSIONS: dimensions,
    MILVUS_ADDRESS: endpoints.milvusAddress,
    MILVUS_ALIAS: 'kb_m2_vectors',
    RAG_VECTOR_BACKEND: 'milvus',
  });
  const make = (module, name, ...args) => new (load(module)[name])(...args);
  const routes = make(
    'indexing/vector-route.store.js',
    'VectorRouteStore',
    source,
    config,
  );
  const proofs = make(
    'indexing/vector-generation-proof.store.js',
    'VectorGenerationProofStore',
    source,
    routes,
  );
  const retention = make(
    'indexing/generation-retention.store.js',
    'GenerationRetentionStore',
    source,
  );
  const heads = make(
    'indexing/index-generation.store.js',
    'IndexGenerationStore',
    source,
    retention,
    proofs,
  );
  const es = make(
    'pipeline/vector-index/vector-index.service.js',
    'VectorIndexService',
    config,
    heads,
  );
  const embedding = { fingerprint: spaceId, dimensions };
  const catalog = make(
    'pipeline/semantic-index/milvus-catalog.adapter.js',
    'MilvusCatalogAdapter',
    config,
  );
  const writer = make(
    'pipeline/semantic-index/rag-generation.writer.js',
    'RagGenerationWriter',
    es,
    routes,
    proofs,
    catalog,
    embedding,
  );
  const gateway = make(
    'pipeline/semantic-index/rag-index.gateway.js',
    'RagIndexGateway',
    es,
    routes,
    proofs,
    catalog,
    embedding,
    source,
    writer,
  );
  const migration = make(
    'pipeline/semantic-index/vector-migration.service.js',
    'VectorMigrationService',
    source,
    routes,
    proofs,
    es,
    catalog,
  );
  const switches = make(
    'pipeline/semantic-index/vector-switch.service.js',
    'VectorSwitchService',
    source,
    embedding,
    routes,
    migration,
    catalog,
  );
  const builds = make(
    'indexing/index-build.service.js',
    'IndexBuildService',
    heads,
  );
  return {
    config,
    source,
    routes,
    proofs,
    heads,
    es,
    embedding,
    catalog,
    writer,
    gateway,
    migration,
    switches,
    builds,
    async close() {
      await Promise.allSettled([
        es.onModuleDestroy(),
        catalog.onModuleDestroy(),
        source.destroy(),
      ]);
    },
  };
}
module.exports = { VectorEnvironment, runtime };
