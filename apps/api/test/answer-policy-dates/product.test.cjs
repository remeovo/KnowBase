const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const { ValidationPipe } = require('@nestjs/common');
const { Reflector } = require('@nestjs/core');
const { Test } = require('@nestjs/testing');
const { DataSource } = require('typeorm');
const {
  DeliveryTestEnvironment,
  eventually,
} = require('../delivery/environment.cjs');
const { load } = require('../delivery/runtime.cjs');
const {
  cases,
  documents,
} = require('../../../../benchmarks/knowbase-policy-dates-v1/corpus.json');
const {
  rules,
  requests,
} = require('../../../../benchmarks/knowbase-policy-dates-v1/prototype-inputs.json');

const { Document } = load('documents/entities/document.entity.js');
const { User } = load('users/entities/user.entity.js');
const { DocumentAccessService } = load(
  'authorization/document-access.service.js',
);
const { SourceQueryService } = load('rag/source-query.service.js');
const { RolesGuard } = load('common/auth/roles.guard.js');
const { WorkspaceAccessStore } = load('workspaces/workspace-access.store.js');
const { TravelPolicyController } = load(
  'travel-policy/travel-policy.controller.js',
);
const { TravelPolicyService } = load('travel-policy/travel-policy.service.js');
const { TravelPolicyStore } = load('travel-policy/travel-policy.store.js');
const { TravelPolicySources } = load('travel-policy/travel-policy-sources.js');
const workspace = '00000000-0000-4000-8000-000000000001';
const env = new DeliveryTestEnvironment();
const actors = new Map();
const sources = new Map();
const published = new Map();
let db, app, other, onResolve;

before(
  async () => {
    await env.start();
    db = await new DataSource({
      type: 'postgres',
      url: env.databaseUrl,
      entities: [Document, User],
    }).initialize();
    other = randomUUID();
    await db.query(
      "INSERT INTO kh_workspace (id,name,kind) VALUES ($1,'Other','ORGANIZATION')",
      [other],
    );
    for (const [username, role, workspaceId] of [
      ['admin', 'ADMIN', workspace],
      ['reader', 'MEMBER', workspace],
      ['outside', 'ADMIN', other],
    ]) {
      const user = await db
        .getRepository(User)
        .save({
          username,
          displayName: username,
          passwordHash: 'unused',
          role,
        });
      await db.query(
        'INSERT INTO kh_workspace_member (workspace_id,user_id,role) VALUES ($1,$2,$3)',
        [workspaceId, user.id, role],
      );
      actors.set(username, {
        ...user,
        workspace: { id: workspaceId, kind: 'ORGANIZATION', role, team: null },
      });
    }
    const access = new DocumentAccessService(db.getRepository(Document));
    const module = await Test.createTestingModule({
      controllers: [TravelPolicyController],
      providers: [
        TravelPolicyService,
        TravelPolicyStore,
        TravelPolicySources,
        WorkspaceAccessStore,
        { provide: DataSource, useValue: db },
        { provide: DocumentAccessService, useValue: access },
        {
          provide: SourceQueryService,
          useValue: {
            resolve: async (id) => {
              const item = [...sources.values()].find(
                (x) => x.documentId === id,
              );
              await onResolve?.();
              return { excerpt: item?.text };
            },
          },
        },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use((req, _res, next) => {
      req.user = actors.get(req.headers['x-fixture-user']);
      next();
    });
    app.useGlobalGuards(new RolesGuard(app.get(Reflector)));
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    for (const doc of documents) {
      const d = await db.getRepository(Document).save({
        title: doc.title,
        fileName: `${doc.id}.md`,
        mimeType: 'text/markdown',
        fileSize: 100,
        storageKey: randomUUID(),
        contentId: randomUUID(),
        uploaderId: actors.get('admin').id,
        status: 'PUBLISHED',
        parseStatus: 'READY',
        version: 1,
        workspaceId: workspace,
        permissions: { visibility: 'PUBLIC' },
      });
      const generation = randomUUID();
      await db.query(
        "INSERT INTO kh_index_head (document_id,pipeline,generation,version) VALUES ($1,'rag',$2,1)",
        [d.id, generation],
      );
      sources.set(doc.id, {
        documentId: d.id,
        version: 1,
        contentId: d.contentId,
        generation,
        chunkIndex: 0,
        text: doc.text,
      });
    }
    for (const rule of rules) {
      if (rule.approved === false || rule.requiresApproval) continue;
      for (const city of rule.cities) {
        const reply = await api(
          'admin',
          'POST',
          '',
          approvalInput(rule, city),
          201,
        );
        published.set(`${rule.id}:${city}`, reply);
      }
    }
  },
  { timeout: 120000 },
);

after(async () => {
  try {
    await app?.close();
    if (db?.isInitialized) await db.destroy();
  } finally {
    await env.close();
  }
});

function approvalInput(rule, city) {
  const { text, ...reference } = sources.get(rule.source);
  const prior = rules.find(
    ({ supersedes, requiresApproval }) =>
      supersedes === rule.id && requiresApproval,
  );
  return {
    ...reference,
    quote: text,
    city,
    traveler: rule.role,
    startsOn: rule.from,
    endsBefore: rule.until,
    amountFen: rule.amount * 100,
    approvedAmountFen: prior ? prior.amount * 100 : null,
  };
}

async function api(actor, method, path, input, expected = 200) {
  if (path === '/lookup' && input?.role !== undefined) {
    const { role, ...rest } = input;
    input = { ...rest, traveler: role };
  }
  const response = await fetch(`${await app.getUrl()}/travel-policies${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-fixture-user': actor },
    body: input && JSON.stringify(input),
  });
  const json = await response.json();
  assert.equal(response.status, expected, JSON.stringify(json));
  if (path === '/lookup' && response.ok)
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  return json;
}

for (const item of cases) {
  test(item.id, async () => {
    const result = await api('reader', 'POST', '/lookup', requests[item.id]);
    assert.equal(result.status, item.expected.status);
    if (result.status === 'answered') {
      const [option] = result.options;
      assert.equal(option.amountFen, item.expected.amount * 100);
      assert.ok(option.evidence.length);
      const allowed = item.expected.evidence.map(
        (key) => sources.get(key).documentId,
      );
      assert.ok(
        option.evidence.every(({ documentId }) => allowed.includes(documentId)),
      );
      assert.ok(
        option.evidence.every(
          ({ reference, quote }) =>
            reference.version === 1 &&
            quote.includes(`${item.expected.amount}元/晚`),
        ),
      );
    }
    if (result.status === 'conflict')
      assert.deepEqual(
        result.options.map(({ amountFen }) => amountFen),
        [56000, 69000],
      );
    if (result.status === 'clarification') assert.ok(result.fields.length);
  });
}

test('invalid dates rejected and missing city identified without disclosing clauses', async () => {
  await api(
    'reader',
    'POST',
    '/lookup',
    { ...requests['a-first'], date: '2026-02-29' },
    400,
  );
  assert.deepEqual(
    await api('reader', 'POST', '/lookup', requests['a-city-missing']),
    { status: 'clarification', fields: ['city'] },
  );
  assert.deepEqual(
    await api('reader', 'POST', '/lookup', requests['b-vague-date']),
    { status: 'clarification', fields: ['date'] },
  );
});

test('members cannot approve, cross-workspace lookups and management return no rules', async () => {
  const item = approvalInput(rules[0], '上海');
  await api('reader', 'POST', '', item, 403);
  await api('reader', 'GET', '', undefined, 403);
  await api('outside', 'POST', '', item, 409);
  assert.deepEqual(await api('outside', 'GET', ''), { items: [], next: null });
  assert.deepEqual(
    await api('outside', 'POST', '/lookup', requests['a-first']),
    { status: 'insufficient' },
  );
});

test('a newer private policy cannot revive the old expired rule or expose conflicts', async () => {
  const replacement = sources.get('b-replacement').documentId;
  const conflict = sources.get('b-conflict').documentId;
  for (const id of [replacement, conflict])
    await db
      .getRepository(Document)
      .update(id, { permissions: { visibility: 'PRIVATE' } });
  assert.deepEqual(
    await api('reader', 'POST', '/lookup', requests['b-replace-first']),
    { status: 'insufficient' },
  );
  assert.equal(
    (await api('reader', 'POST', '/lookup', requests['b-replace-last']))
      .options[0].amountFen,
    39000,
  );
  const visible = await api('reader', 'POST', '/lookup', requests['b-overlap']);
  assert.equal(visible.status, 'answered');
  assert.deepEqual(
    visible.options.map(({ amountFen }) => amountFen),
    [56000],
  );
  assert.ok(!JSON.stringify(visible).includes(conflict));
});

test('withdrawal and revision changes prevent old bindings from returning', async () => {
  const policy = published.get('a-beijing:北京');
  await api(
    'admin',
    'POST',
    `/${policy.id}/withdraw`,
    { revision: policy.revision },
    201,
  );
  await api(
    'admin',
    'POST',
    `/${policy.id}/withdraw`,
    { revision: policy.revision },
    409,
  );
  assert.deepEqual(
    await api('reader', 'POST', '/lookup', requests['a-other-city']),
    { status: 'insufficient' },
  );
  const old = sources.get('a-old');
  await db.getRepository(Document).update(old.documentId, { version: 2 });
  assert.deepEqual(
    await api('reader', 'POST', '/lookup', requests['a-early']),
    { status: 'insufficient' },
  );
  await db.query(
    "UPDATE kh_index_head SET generation=$2 WHERE document_id=$1 AND pipeline='rag'",
    [sources.get('a-vendor').documentId, randomUUID()],
  );
  assert.deepEqual(
    await api('reader', 'POST', '/lookup', requests['a-vendor']),
    { status: 'insufficient' },
  );
});

test('invalid quote and a revision change during review do not persist a rule', async () => {
  const item = approvalInput(
    rules.find((row) => row.id === 'c-jan'),
    '杭州',
  );
  const count = (await api('admin', 'GET', '')).items.length;
  await api('admin', 'POST', '', { ...item, quote: '伪造引用' }, 400);
  onResolve = () =>
    db.getRepository(Document).update(item.documentId, { version: 2 });
  try {
    await api('admin', 'POST', '', item, 409);
  } finally {
    onResolve = undefined;
  }
  assert.equal((await api('admin', 'GET', '')).items.length, count);
});

test('a source mutation that wins the document lock prevents the in-flight lookup from exposing the old clause', async () => {
  const id = sources.get('a-new').documentId;
  const duplicate = sources.get('a-repeat').documentId;
  await db
    .getRepository(Document)
    .update(duplicate, { permissions: { visibility: 'PRIVATE' } });
  const writer = db.createQueryRunner();
  await writer.connect();
  await writer.startTransaction();
  let pending;
  try {
    await writer.query('SELECT id FROM kh_document WHERE id=$1 FOR UPDATE', [
      id,
    ]);
    pending = api('reader', 'POST', '/lookup', requests['a-first']);
    // Observe the blocked row lock before making the source private.
    await eventually(
      async () =>
        (await db.query('SELECT 1 FROM pg_locks WHERE NOT granted')).length > 0,
      'lookup waiting for source writer',
      800,
    );
    await writer.manager.update(Document, id, {
      permissions: { visibility: 'PRIVATE' },
    });
    await writer.commitTransaction();
    assert.deepEqual(await pending, { status: 'insufficient' });
  } finally {
    if (writer.isTransactionActive) await writer.rollbackTransaction();
    await writer.release();
    await pending?.catch(() => {});
  }
});
