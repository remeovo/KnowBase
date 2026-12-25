const assert = require('node:assert/strict');
const path = require('node:path');
const {
  ResilienceEnvironment,
  eventually,
} = require('../ingestion/resilience/environment.cjs');
class LifecycleEnvironment extends ResilienceEnvironment {
  applicationEntrypoint = path.join(__dirname, 'test-app.cjs');
  applicationEnvironment = {
    ...this.applicationEnvironment,
    DOCUMENT_PARSER: 'native',
    EMBEDDING_PROVIDER: 'ollama',
    CHAT_MODEL_PROVIDER: 'ollama',
    OLLAMA_BASE_URL: 'http://127.0.0.1:1',
    EMBEDDING_MODEL_REVISION: 'lifecycle-fixture-v1',
    OLLAMA_KG_MODEL_REVISION: 'lifecycle-fixture-v1',
    RAG_RERANKER: 'rule',
    DEEPSEEK_API_KEY: '',
    OPENAI_API_KEY: '',
    LANGFUSE_ENABLED: 'false',
    MINERU_BASE_URL: 'http://127.0.0.1:1',
  };
  constructor() {
    super();
    if (process.env.INDEX_TEST_STARTUP_SECONDS) {
      const seconds = Number(process.env.INDEX_TEST_STARTUP_SECONDS);
      assert.ok(Number.isInteger(seconds) && seconds >= 90 && seconds <= 300);
      this.startupWaitSeconds = seconds;
    }
    if (process.env.LIFECYCLE_VECTOR_BACKEND === 'milvus') {
      this.composeFiles.push('docker-compose.milvus.yml');
      this.applicationEnvironment.RAG_VECTOR_BACKEND = 'milvus';
      this.applicationEnvironment.LIFECYCLE_MANAGED_VECTOR = 'true';
    }
  }
  async launchApplication() {
    if (this.applicationEnvironment.LIFECYCLE_MANAGED_VECTOR === 'true') {
      const port = (await this.compose('port', 'milvus', '19530'))
        .split(':')
        .pop();
      this.applicationOptions.env.MILVUS_ADDRESS = `127.0.0.1:${port}`;
    }
    return super.launchApplication();
  }
  events = [];
  async published(id, version) {
    await eventually(
      async () => {
        const rows = await this.source.query(
          'SELECT * FROM kh_index_head WHERE document_id=$1',
          [id],
        );
        return (
          rows.length === 3 &&
          rows.every((r) => !r.deleted && r.version === version && r.generation)
        );
      },
      'all three current generations',
      45000,
    );
  }
  async trace(question) {
    const state = await this.command('stats');
    if (state.outboundFetches !== 0) throw Error('Unexpected outbound fetch');
    const trace = state.traces.findLast((x) => x.question === question);
    if (!trace) throw Error('Missing answer trace');
    return trace;
  }
}
module.exports = { LifecycleEnvironment, eventually };
