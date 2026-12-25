const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { stat } = require('node:fs/promises');
const { promisify } = require('node:util');
const { GraphEnvironment } = require('./retrieve.cjs');

const exec = promisify(execFile);
const localEnvironment = new Set(
  `PORT API_HOST POSTGRES_HOST POSTGRES_PORT POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD MONGODB_URI RABBITMQ_URL JWT_SECRET RUSTFS_ENDPOINT RUSTFS_PORT RUSTFS_USE_SSL RUSTFS_ACCESS_KEY RUSTFS_SECRET_KEY RUSTFS_BUCKET PUBLIC_API_BASE_URL ELASTICSEARCH_NODE ELASTICSEARCH_DOCUMENT_INDEX ELASTICSEARCH_CHUNK_INDEX NEO4J_URI NEO4J_USER NEO4J_PASSWORD MILVUS_ADDRESS INGESTION_ASYNC_ENABLED PIPELINE_WORKERS_ENABLED OUTBOX_RELAY_ENABLED OUTBOX_POLL_INTERVAL_MS OUTBOX_BATCH_SIZE LANGFUSE_ENABLED EMBEDDING_PROVIDER CHAT_MODEL_PROVIDER OLLAMA_CHAT_MODEL OLLAMA_BASE_URL OLLAMA_EMBEDDING_MODEL EMBEDDING_MODEL_REVISION RAG_EMBEDDING_DIMENSIONS RAG_CHUNK_SIZE RAG_CHUNK_OVERLAP OLLAMA_KG_MODEL OLLAMA_KG_MODEL_REVISION OLLAMA_KG_SPLIT_ON_OVERFLOW OLLAMA_KG_PROSE_ONLY OLLAMA_KG_MAX_OUTPUT_TOKENS OLLAMA_KG_TIMEOUT_MS INDEX_GENERATION_GC_ENABLED RAG_VECTOR_BACKEND RAG_RERANKER BGE_RERANK_URL GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED RAG_DIRECTED_ROUTE_EVIDENCE`.split(
    ' ',
  ),
);

async function localComposeEnvironment() {
  assert.ok(
    !process.env.NODE_USE_ENV_PROXY &&
      ![process.env.NODE_OPTIONS, ...process.execArgv].some((options) =>
        options?.includes('--use-env-proxy'),
      ),
    'Disable the HTTP proxy for local evaluation',
  );
  const env = Object.fromEntries(
    ['PATH', 'HOME']
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  const { stdout } = await exec(
    'docker',
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    { env, timeout: 5000 },
  );
  const endpoint = stdout.trim();
  assert.match(
    endpoint,
    /^unix:\/\/\/[^\r\n]+$/u,
    'Expected a local Docker socket',
  );
  assert.ok(
    (await stat(endpoint.slice('unix://'.length))).isSocket(),
    'Expected a local Docker socket',
  );
  return { ...env, DOCKER_HOST: endpoint, COMPOSE_DISABLE_ENV_FILE: '1' };
}

class PrivateGraphEnvironment extends GraphEnvironment {
  constructor(snapshot, withRouteLookup, composeEnvironment) {
    super('graph-declared-route-business-v1', '--split-graph');
    this.snapshot = snapshot;
    this.composeEnvironment = { ...composeEnvironment };
    this.applicationEnvironment.API_HOST = '127.0.0.1';
    this.applicationEnvironment.GRAPH_DECLARED_ROUTE_LOOKUP_ENABLED =
      String(withRouteLookup);
  }

  async compose(...args) {
    const pull = args.indexOf('--pull');
    if (args[0] === 'up' && pull !== -1) args[pull + 1] = 'never';
    return super.compose(...args);
  }

  async launchApplication() {
    this.applicationOptions.cwd = this.snapshot;
    this.applicationOptions.env = Object.fromEntries(
      Object.entries(this.applicationOptions.env).filter(([key]) =>
        localEnvironment.has(key),
      ),
    );
    return super.launchApplication();
  }

  async verifyCleaned() {
    const remaining = await Promise.all(
      ['container', 'volume', 'network'].map(async (kind) => {
        const { stdout } = await exec(
          'docker',
          [
            kind,
            'ls',
            ...(kind === 'container' ? ['--all'] : []),
            '--quiet',
            '--filter',
            `label=com.docker.compose.project=${this.project}`,
          ],
          { env: this.composeEnvironment, timeout: 10000 },
        );
        return stdout.trim();
      }),
    );
    return remaining.every((resources) => !resources);
  }
}

module.exports = { PrivateGraphEnvironment, localComposeEnvironment };
