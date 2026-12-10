// Real PostgreSQL, Nest HTTP, LangGraph and LiteLLM; upstream is local and free.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { DataSource } = require('typeorm');
const { ConfigService } = require('@nestjs/config');
const { Test } = require('@nestjs/testing');
const {
  DeliveryTestEnvironment,
  eventually,
} = require('../delivery/environment.cjs');
const { load } = require('../delivery/runtime.cjs');
const { startGateway } = require('../model-gateway/environment.cjs');
const get = (file, name) => load(file)[name];
const Document = get('documents/entities/document.entity.js', 'Document');
const User = get('users/entities/user.entity.js', 'User');
const env = new DeliveryTestEnvironment();
let db, gateway, upstream, scenario;
before(
  async () => {
    await env.start();
    db = await new DataSource({
      type: 'postgres',
      url: env.databaseUrl,
      entities: [Document, User],
    }).initialize();
    upstream = createServer(async (req, res) => {
      let input = '';
      for await (const part of req) input += part;
      const body = JSON.parse(input);
      assert.equal(body.model, 'deepseek-flash');
      const state = scenario;
      state.calls++;
      const prompt = body.messages
        .map((x) => (typeof x.content === 'string' ? x.content : ''))
        .join('\n');
      const analyzing = prompt.startsWith('分析知识库问题');
      const assessing = prompt.startsWith('判断证据能否覆盖');
      const reviewing = prompt.startsWith('检查回答是否有据且完整');
      const planning = prompt.includes('你是知识库检索查询改写器');
      const stage = analyzing
        ? 'analysis'
        : assessing
          ? 'assessment'
          : reviewing
            ? 'review'
            : planning
              ? 'planning'
              : state.generated++ === 0
                ? 'initial'
                : 'second-generation';
      if (stage === state.hold) {
        state.entered = true;
        res.on('close', () => {
          if (!res.writableFinished) state.aborted++;
        });
        return;
      }
      let content;
      if (analyzing)
        content = JSON.stringify({
          query: '差旅额度是多少？',
          clarification: null,
          requirements: ['差旅额度'],
        });
      else if (assessing) {
        const input = JSON.parse(prompt.split('\n').at(-1));
        const source = input.sources.at(-1);
        content = JSON.stringify({
          items: [
            {
              requirement: 1,
              status: 'supported',
              evidence: [
                { sourceId: source.sourceId, quote: source.content },
              ],
            },
          ],
        });
      } else if (reviewing)
        content = JSON.stringify({ supported: true, missing: [] });
      else if (planning) {
        const input = JSON.parse(prompt.split('\n').at(-1));
        content = input.evidence.length
          ? '{"query":"差旅额度规程"}'
          : '{"query":null}';
      }
      else if (stage === 'initial')
        content = '{"status":"insufficient","claims":[]}';
      else
        content = JSON.stringify({
          status: 'answered',
          claims: [
            {
              text: '额度五千元。',
              evidence: [{ sourceId: 'S2', quote: '差旅额度为五千元。' }],
            },
          ],
        });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: randomUUID(),
          object: 'chat.completion',
          model: 'deepseek-flash',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 10,
            total_tokens: 20,
          },
        }),
      );
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    gateway = await startGateway({
      upstream: 'http://127.0.0.1:' + upstream.address().port + '/v1',
      output:
        process.env.M6_DECISION_ACCESS_OUTPUT ||
        'reports/modernization-m6/decision-access-gateway-' + process.pid,
    });
  },
  { timeout: 180000 },
);
after(async () => {
  await gateway?.close();
  if (upstream)
    await new Promise((r) => {
      upstream.close(r);
      upstream.closeAllConnections();
    });
  if (db?.isInitialized) await db.destroy();
  await env.close();
});
async function fixture(hold) {
  const user = await db.getRepository(User).save({
    username: randomUUID(),
    displayName: 'reader',
    passwordHash: 'unused',
    role: 'MEMBER',
    team: 'A',
  });
  const create = (title) =>
    db.getRepository(Document).save({
      title,
      fileName: 'fixture.md',
      mimeType: 'text/markdown',
      fileSize: 10,
      storageKey: randomUUID(),
      contentId: randomUUID(),
      uploaderId: 'owner',
      status: 'PUBLISHED',
      parseStatus: 'READY',
      version: 1,
      permissions: { visibility: 'PUBLIC' },
    });
  const a = await create('差旅入口'),
    b = await create('差旅额度规程');
  const item = (d, content) => ({
    documentId: d.id,
    documentVersion: 1,
    chunkId: d.id,
    chunkIndex: 0,
    title: d.title,
    content,
    sources: ['semantic'],
    score: 1,
    rerankScore: 1,
    tags: [],
    category: null,
    team: null,
    keywordScore: null,
    semanticScore: 1,
  });
  const state = (scenario = {
    hold,
    calls: 0,
    generated: 0,
    retrievals: 0,
    entered: false,
    aborted: 0,
    release: null,
  });
  const model = new (get(
    'answer/chat-model.service.js',
    'ChatModelService',
  ))(
    new ConfigService({
      CHAT_MODEL_PROVIDER: 'litellm',
      LITELLM_BASE_URL: gateway.origin + '/v1',
      LITELLM_API_KEY: gateway.key,
      LITELLM_MODEL: 'deepseek-flash',
    }),
  );
  const prompts = new (get(
    'answer/answer-prompt.service.js',
    'AnswerPromptService',
  ))();
  const context = new (get(
    'answer/answer-parent-context.service.js',
    'AnswerParentContextService',
  ))(
    new (get('answer/answer-context.service.js', 'AnswerContextService'))(
      prompts,
    ),
    { neighbors: async () => [], validate: async () => {} },
  );
  const access = new (get(
    'answer/answer-source-access.service.js',
    'AnswerSourceAccessService',
  ))(
    new (get(
      'answer/answer-source-access.store.js',
      'AnswerSourceAccessStore',
    ))(
      db,
      new (get(
        'authorization/document-access.service.js',
        'DocumentAccessService',
      ))(db.getRepository(Document)),
    ),
  );
  const retrieval = {
    retrieve: async () => {
      state.retrievals++;
      if (state.retrievals === 2 && hold === 'second-retrieval') {
        state.entered = true;
        await new Promise((r) => (state.release = r));
      }
      return {
        items: [
          state.retrievals === 1
            ? item(a, '差旅按规程执行。')
            : item(b, '差旅额度为五千元。'),
        ],
        graphUsed: false,
      };
    },
  };
  const service = new (get('answer/answer.service.js', 'AnswerService'))(
    {
      retrieve: async () => {
        state.retrievals++;
        if (state.retrievals === 2 && hold === 'second-retrieval') {
          state.entered = true;
          await new Promise((r) => (state.release = r));
        }
        return {
          items: [
            state.retrievals === 1
              ? item(a, '差旅按规程执行。')
              : item(b, '差旅额度为五千元。'),
          ],
          graphUsed: false,
        };
      },
    },
    context,
    new (get(
      'answer/answer-generation.service.js',
      'AnswerGenerationService',
    ))(model, prompts),
    new (get(
      'answer/answer-citation.service.js',
      'AnswerCitationService',
    ))(),
    {
      startAnswerTrace: () => ({}),
      recordRetrieval() {},
      recordGrounding() {},
      recordGeneration() {},
      completeAnswer() {},
      failAnswer() {},
    },
    access,
    new (get(
      'answer/answer-query-refinement.service.js',
      'AnswerQueryRefinementService',
    ))(model),
    require('./runtime.cjs').decisionFlow({
      model,
      prompts,
      parent: context,
      retrieval,
      sourceAccess: access,
    }),
  );
  const module = await Test.createTestingModule({
    controllers: [get('answer/answer.controller.js', 'AnswerController')],
    providers: [
      { provide: DataSource, useValue: db },
      { provide: ConfigService, useValue: new ConfigService({}) },
      get(
        'answer/answer-request-budget.service.js',
        'AnswerRequestBudgetService',
      ),
      {
        provide: get('answer/answer.service.js', 'AnswerService'),
        useValue: service,
      },
    ],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  await app.listen(0, '127.0.0.1');
  const url = (await app.getUrl()) + '/rag/answer';
  return {
    state,
    a,
    b,
    user,
    app,
    request: (signal) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: '差旅额度是多少？', topK: 5 }),
        signal: signal || AbortSignal.timeout(15000),
      }),
  };
}
test('successful second retrieval publishes independent sources exactly once', async () => {
  const f = await fixture();
  try {
    const r = await f.request();
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.equal(body.status, 'answered');
    assert.equal(body.citations[0].documentId, f.b.id);
    assert.equal(f.state.calls, 7);
    assert.equal(f.state.retrievals, 2);
  } finally {
    await f.app.close();
  }
});
for (const [hold, mutation] of [
  ['planning', 'permissions'],
  ['planning', 'delete'],
  ['planning', 'version'],
  ['planning', 'disabled'],
  ['second-retrieval', 'permissions'],
  ['second-generation', 'permissions'],
  ['second-generation', 'new-source'],
])
  test(
    hold + ' stops after committed ' + mutation,
    async () => {
      const f = await fixture(hold);
      try {
        const pending = f.request();
        await eventually(
          () => f.state.entered,
          'held stage entered',
          10000,
        );
        if (mutation === 'delete')
          await db.getRepository(Document).delete(f.a.id);
        else if (mutation === 'version')
          await db.getRepository(Document).update(f.a.id, { version: 2 });
        else if (mutation === 'disabled')
          await db
            .getRepository(User)
            .update(f.user.id, { active: false });
        else
          await db
            .getRepository(Document)
            .update(mutation === 'new-source' ? f.b.id : f.a.id, {
              permissions: { visibility: 'PRIVATE' },
            });
        const r = await pending;
        assert.equal(r.status, 409);
        const body = await r.json();
        assert.equal(body.code, 'ANSWER_SOURCE_CHANGED');
        assert.ok(!('answer' in body));
        if (hold !== 'second-retrieval')
          await eventually(
            () => f.state.aborted === 1,
            'upstream cancellation',
            5000,
          );
        assert.equal(f.state.calls, hold === 'second-generation' ? 6 : 4);
      } finally {
        f.state.release?.();
        await f.app.close();
      }
    },
    { timeout: 25000 },
  );
test(
  'caller cancellation during planning aborts the upstream and never starts second retrieval',
  async () => {
    const f = await fixture('planning'),
      controller = new AbortController();
    try {
      const pending = f.request(controller.signal).then(
        () => {
          throw Error('Unexpected response');
        },
        (e) => e,
      );
      await eventually(() => f.state.entered, 'planning entered', 10000);
      controller.abort();
      await pending;
      await eventually(
        () => f.state.aborted === 1,
        'upstream cancelled',
        5000,
      );
      assert.equal(f.state.calls, 4);
      assert.equal(f.state.retrievals, 1);
    } finally {
      await f.app.close();
    }
  },
  { timeout: 25000 },
);

test('an explicitly referenced source becomes ready after a new active generation, while private drafts remain hidden', async () => {
  const f = await fixture();
  try {
    const documents = new (get(
      'documents/document-query.service.js',
      'DocumentQueryService',
    ))(
      db.getRepository(Document),
      {},
      new (get(
        'authorization/document-access.service.js',
        'DocumentAccessService',
      ))(db.getRepository(Document)),
    );
    const generations = new (get(
      'indexing/index-generation.store.js',
      'IndexGenerationStore',
    ))(db);
    const readiness = new (get(
      'answer/decision/answer-readiness.service.js',
      'AnswerReadinessService',
    ))(documents, generations);
    const uniqueTitle = '差旅额度规程-' + randomUUID();
    await db
      .getRepository(Document)
      .update(f.b.id, { title: uniqueTitle });
    const question = `《${uniqueTitle}》的上限是多少？`;
    assert.equal(await readiness.pending(question, f.user), true);
    await db.query(
      "INSERT INTO kh_index_head(document_id,pipeline,generation,version,deleted) VALUES($1,'rag',$2,1,false)",
      [f.b.id, randomUUID()],
    );
    assert.equal(await readiness.pending(question, f.user), false);
    await db.getRepository(Document).update(f.b.id, { version: 2 });
    assert.equal(await readiness.pending(question, f.user), true);
    await db.query(
      "UPDATE kh_index_head SET version=2,generation=$2 WHERE document_id=$1 AND pipeline='rag'",
      [f.b.id, randomUUID()],
    );
    assert.equal(await readiness.pending(question, f.user), false);
    await db.getRepository(Document).update(f.b.id, {
      status: 'DRAFT',
      permissions: { visibility: 'PRIVATE' },
    });
    assert.equal(await readiness.pending(question, f.user), false);
  } finally {
    await f.app.close();
  }
});
