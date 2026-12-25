const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { mkdir, mkdtemp } = require('node:fs/promises');
const path = require('node:path');
const { root } = require('../ingestion/complex-quality/trace.cjs');
const {
  LifecycleEnvironment,
} = require('../access-lifecycle/environment.cjs');
const {
  fixture,
  upload,
  publish,
  remove,
} = require('../access-lifecycle/fixtures.cjs');
const { httpClient } = require('../ingestion/acceptance/http.cjs');

const env = new LifecycleEnvironment();
before(
  async () => {
    const directory = path.join(root, 'reports/feedback-experiment');
    await mkdir(directory, { recursive: true });
    await env.start(await mkdtemp(path.join(directory, 'workflow-')));
  },
  { timeout: Math.max(150000, env.startupWaitSeconds * 1000 + 60000) },
);
after(
  async () => {
    try {
      if (env.api?.connected)
        assert.equal((await env.command('stats')).outboundFetches, 0);
    } finally {
      await env.close();
    }
  },
  { timeout: 120000 },
);

function sourceUrl(source) {
  return `/documents/${source.documentId}/source?${new URLSearchParams(source.sourceReference)}`;
}

function ask(actor, question, topK = 3) {
  return actor('POST', '/rag/answer', { question, topK }, 201);
}

test(
  'reports an actual citation, diagnoses a stale source and verifies the original question',
  { timeout: 150000 },
  async () => {
    const actors = {};
    for (const role of ['admin', 'owner', 'reader', 'outsider'])
      actors[role] = await env.login(role);
    const context = { env, actors };
    const input = fixture('feedback-lifecycle');
    const title = '差旅住宿管理办法';
    const document = await publish(
      context,
      await upload(context, {
        ...input,
        token: title,
        text: `${input.text}\n\n一线城市住宿上限为 ¥450/晚。`,
      }),
    );
    assert.equal(document.fileName, `${title}.txt`);
    assert.ok(document.content.markdown.startsWith(`# ${title}\n`));
    const question = '一线城市住宿上限是多少？';
    const original = await ask(actors.reader, question);
    assert.ok(original.feedbackReceipt);
    assert.ok(original.answer.includes(title));
    const citation = original.citations[0];
    assert.ok(citation.sourceReference);
    const api = '/answer-feedback';
    const queue = (status) =>
      actors.admin('GET', `${api}?status=${status}`);
    const report = {
      receipt: original.feedbackReceipt,
      question,
      sourceId: citation.sourceId,
      category: 'citation_wrong',
      note: '新版制度应为 ¥600/晚',
    };

    await actors.outsider('POST', api, report, 400);
    await actors.reader('POST', api, { ...report, sourceId: 'S999' }, 400);
    await actors.reader(
      'POST',
      api,
      { ...report, question: '另一个问题' },
      400,
    );
    const scopedCredential = httpClient(
      env.baseUrl,
      original.feedbackReceipt,
      env.events,
    );
    await scopedCredential('GET', '/auth/me', undefined, 401);
    const [saved, duplicate] = await Promise.all([
      actors.reader('POST', api, report, 201),
      actors.reader('POST', api, report, 201),
    ]);
    assert.deepEqual(saved, duplicate);
    assert.match(saved.id, /^[\da-f-]{36}$/);
    await actors.reader(
      'GET',
      `${api}?status=needs_diagnosis`,
      undefined,
      403,
    );
    await actors.admin('GET', `${api}?status=unknown`, undefined, 400);
    await actors.reader(
      'POST',
      `${api}/${saved.id}/diagnosis`,
      { revision: 1, cause: 'materials', repair: 'unauthorized' },
      403,
    );
    const { items } = await actors.admin('GET', api);
    assert.equal(items.length, 1);
    const entry = items[0];
    assert.deepEqual((await queue('needs_diagnosis')).items, [entry]);
    assert.deepEqual((await queue('needs_verification')).items, []);
    assert.equal(entry.question, question);
    assert.equal(entry.topK, 3);
    assert.deepEqual(
      entry.sources[0].sourceReference,
      citation.sourceReference,
    );
    assert.ok(
      !JSON.stringify(entry).includes(input.secret),
      'Queue must not retain source excerpts',
    );
    assert.ok(
      (
        await actors.admin('GET', sourceUrl(entry.sources[0]))
      ).excerpt.includes('¥450'),
    );
    await actors.admin(
      'POST',
      `${api}/${saved.id}/verification`,
      { revision: 1, receipt: original.feedbackReceipt, note: 'too early' },
      409,
    );

    await actors.owner('PATCH', `/documents/${document.id}`, {
      visibility: 'PRIVATE',
    });
    await actors.reader('GET', sourceUrl(entry.sources[0]), undefined, 403);
    await actors.owner('PATCH', `/documents/${document.id}`, {
      visibility: 'PUBLIC',
    });
    await actors.owner('PUT', `/documents/${document.id}/content`, {
      markdown: `${input.text}\n\n一线城市住宿上限为 ¥600/晚。`,
    });
    const revised = await publish(context, document);
    await actors.admin('GET', sourceUrl(entry.sources[0]), undefined, 409);
    const early = await ask(actors.admin, question);
    const diagnosis = await actors.admin(
      'POST',
      `${api}/${saved.id}/diagnosis`,
      {
        revision: 1,
        cause: 'materials',
        repair: '发布新版制度并核对原问句',
      },
      201,
    );
    assert.equal(diagnosis.revision, 2);
    assert.deepEqual((await queue('needs_diagnosis')).items, []);
    assert.deepEqual((await queue('needs_verification')).items, [
      diagnosis,
    ]);
    await actors.admin(
      'POST',
      `${api}/${saved.id}/diagnosis`,
      { revision: 1, cause: 'materials', repair: '过期提交' },
      409,
    );
    await actors.admin(
      'POST',
      `${api}/${saved.id}/verification`,
      { revision: 2, receipt: early.feedbackReceipt, note: '旧复验结果' },
      400,
    );
    const wrongTopK = await ask(actors.admin, question, 1);
    await actors.admin(
      'POST',
      `${api}/${saved.id}/verification`,
      {
        revision: 2,
        receipt: wrongTopK.feedbackReceipt,
        note: '设置不匹配',
      },
      400,
    );
    const rerun = await ask(actors.admin, entry.question, entry.topK);
    assert.ok(rerun.answer.includes('¥600'));
    const verified = await actors.admin(
      'POST',
      `${api}/${saved.id}/verification`,
      {
        revision: 2,
        receipt: rerun.feedbackReceipt,
        note: '新版原句支持 ¥600/晚',
      },
      201,
    );
    assert.equal(
      verified.recheckSources[0].sourceReference.version,
      revised.version,
    );
    assert.notEqual(verified.recheckRequestId, verified.requestId);
    assert.ok(verified.verifiedAt);
    assert.equal(verified.cause, 'materials');
    assert.equal(verified.repair, diagnosis.repair);
    assert.deepEqual((await queue('needs_verification')).items, []);
    assert.deepEqual((await queue('verified')).items, [verified]);
    await actors.admin(
      'POST',
      `${api}/${saved.id}/verification`,
      { revision: 2, receipt: rerun.feedbackReceipt, note: '重复关闭' },
      409,
    );
    await remove(context, revised);
    const after = (await actors.admin('GET', api)).items[0];
    assert.equal(after.cause, verified.cause);
    assert.equal(after.repair, verified.repair);
    await actors.admin(
      'GET',
      sourceUrl(after.recheckSources[0]),
      undefined,
      404,
    );
    assert.ok(
      !JSON.stringify(after).includes(input.secret),
      'Deleted source text must not be retained in the case',
    );
  },
);

test('filters before paginating and preserves newest-first ordering', async () => {
  const admin = await env.login('admin');
  const seeded = await env.source.query(`
    INSERT INTO kh_answer_feedback
      (request_id, reporter_id, category, question, top_k, note, sources,
       created_at, diagnosed_at, verified_at)
    SELECT gen_random_uuid(), kh_user.id, 'answer_wrong', 'pagination-' || n,
      3, 'test fixture', '[]', statement_timestamp() - n * interval '1 hour',
      CASE WHEN n = 32 THEN statement_timestamp() END,
      CASE WHEN n = 32 THEN statement_timestamp() END
    FROM kh_user CROSS JOIN generate_series(1, 32) AS series(n)
    WHERE kh_user.username = 'acceptance-outsider'
    RETURNING id`);
  try {
    const all = await admin('GET', '/answer-feedback');
    assert.equal(all.items.length, 30);
    assert.ok(
      !all.items.some(({ question }) => question === 'pagination-32'),
    );
    const pending = '/answer-feedback?status=needs_diagnosis';
    const first = await admin('GET', pending);
    assert.equal(first.hasMore, true);
    assert.deepEqual(
      first.items.map(({ question }) => question),
      Array.from({ length: 30 }, (_, index) => `pagination-${index + 1}`),
    );
    const second = await admin('GET', `${pending}&offset=30`);
    assert.equal(second.hasMore, false);
    assert.deepEqual(
      second.items.map(({ question }) => question),
      ['pagination-31'],
    );
    const verified = await admin('GET', '/answer-feedback?status=verified');
    assert.equal(verified.hasMore, false);
    assert.ok(
      verified.items.some(({ question }) => question === 'pagination-32'),
    );
  } finally {
    await env.source.query(
      'DELETE FROM kh_answer_feedback WHERE id = ANY($1::uuid[])',
      [seeded.map(({ id }) => id)],
    );
  }
});

test('a member can add their answer with one request and retries reuse the feedback row', async () => {
  const reader = await env.login('reader');
  const admin = await env.login('admin');
  const outsider = await env.login('outsider');
  const api = '/answer-feedback';
  const add = `${api}/regression`;
  const list = () => admin('GET', `${api}?status=regression`);
  const first = await ask(reader, '试验仓库的日常维护窗口是什么？', 2);
  const input = {
    receipt: first.feedbackReceipt,
    question: first.question,
  };

  await outsider('POST', add, input, 400);
  await reader('POST', add, { ...input, question: '另一个问题' }, 400);
  await reader('POST', add, { ...input, question: ' ' }, 400);
  await reader('GET', `${api}?status=regression`, undefined, 403);
  assert.deepEqual((await list()).items, []);

  const [saved, duplicate] = await Promise.all([
    reader('POST', add, input, 201),
    reader('POST', add, input, 201),
  ]);
  assert.deepEqual(saved, duplicate);
  const [{ id, question, topK, regressionAddedAt, verifiedAt, note }] = (
    await list()
  ).items;
  assert.equal(id, saved.id);
  assert.equal(question, first.question);
  assert.equal(topK, 2);
  assert.ok(regressionAddedAt);
  assert.equal(verifiedAt, null);
  assert.equal(note, '');

  const details = {
    ...input,
    category: 'missing_material',
    note: '缺少维护窗口说明',
  };
  assert.deepEqual(await reader('POST', api, details, 201), saved);
  const [updated] = (await list()).items;
  assert.equal(updated.regressionAddedAt, regressionAddedAt);
  assert.equal(updated.note, details.note);
  assert.equal(updated.category, details.category);

  const second = await ask(reader, '试验仓库的库管交接时间是什么？');
  const secondInput = {
    receipt: second.feedbackReceipt,
    question: second.question,
  };
  const feedback = await reader(
    'POST',
    api,
    {
      ...secondInput,
      category: 'answer_wrong',
      note: '应引用仓库交接制度',
    },
    201,
  );
  assert.deepEqual(await reader('POST', add, secondInput, 201), feedback);
  const collected = (await list()).items;
  assert.deepEqual(
    collected.map(({ id }) => id),
    [feedback.id, saved.id],
  );
  assert.equal(collected[0].note, '应引用仓库交接制度');
});

test('exports a verified synthetic case and reopens the ticket when the reporter adds a note', async () => {
  const reader = await env.login('reader');
  const admin = await env.login('admin');
  const api = '/answer-feedback';
  const answer = await ask(reader, '测试仓库的原始问题是什么？', 2);
  const request = {
    receipt: answer.feedbackReceipt,
    question: answer.question,
  };
  const { id } = await reader('POST', `${api}/regression`, request, 201);
  const exportUrl = `${api}/${id}/regression-case`;
  const input = {
    revision: 1,
    slug: 'shipping-limit',
    question: '虚构运输制度的重量上限是多少？',
    previousExcerpt: '旧版上限为 12 公斤。',
    currentExcerpt: '现行上限为 18 公斤。',
    quote: '现行上限为 18 公斤。',
    expectedAnswer: '重量上限为 18 公斤。',
    visibility: 'TEAM',
  };
  await reader('POST', exportUrl, input, 403);
  await admin('POST', exportUrl, input, 409);
  const diagnosis = await admin(
    'POST',
    `${api}/${id}/diagnosis`,
    {
      revision: 1,
      cause: 'retrieval',
      repair: '确认版本过滤',
    },
    201,
  );
  const recheck = await ask(admin, answer.question, 2);
  const verification = {
    revision: diagnosis.revision,
    receipt: recheck.feedbackReceipt,
    note: '复验完成',
  };
  const verified = await admin(
    'POST',
    `${api}/${id}/verification`,
    verification,
    201,
  );
  const exportInput = { ...input, revision: verified.revision };
  await admin(
    'POST',
    exportUrl,
    { ...exportInput, quote: '不存在的原句' },
    400,
  );
  const exported = await admin('POST', exportUrl, exportInput, 201);
  assert.equal(exported.id, 'feedback-shipping-limit');
  assert.equal(exported.question, input.question);
  assert.equal(exported.topK, 2);
  assert.equal(exported.documents[0].visibility, 'TEAM');
  assert.deepEqual(exported.expected.excluded, ['stale-clause']);
  assert.ok(!JSON.stringify(exported).includes(answer.question));
  assert.ok(!JSON.stringify(exported).includes(id));

  const permissionUrl = `${api}/${id}/permission-regression`;
  const permissionInput = {
    revision: verified.revision,
    slug: 'team-shipping-limit',
    question: input.question,
    currentExcerpt: input.currentExcerpt,
    quote: input.quote,
    expectedAnswer: input.expectedAnswer,
  };
  await reader('POST', permissionUrl, permissionInput, 403);
  await admin(
    'POST',
    permissionUrl,
    { ...permissionInput, quote: '不存在的原句' },
    400,
  );
  const permission = await admin(
    'POST',
    permissionUrl,
    permissionInput,
    201,
  );
  assert.deepEqual(
    permission.cases.map(({ expected }) => expected.result),
    ['answered', 'insufficient', 'blocked'],
  );
  assert.ok(!JSON.stringify(permission).includes(answer.question));
  assert.ok(!JSON.stringify(permission).includes(id));

  const feedback = {
    ...request,
    category: 'missing_material',
    note: '补充一个现象',
  };
  const replies = await Promise.all([
    reader('POST', api, feedback, 201),
    reader('POST', api, feedback, 201),
  ]);
  assert.deepEqual(replies, [{ id }, { id }]);
  const { items } = await admin('GET', `${api}?status=regression`);
  const reopened = items.find((item) => item.id === id);
  assert.equal(reopened.revision, verified.revision + 1);
  assert.equal(reopened.note, feedback.note);
  assert.equal(reopened.category, feedback.category);
  assert.equal(reopened.regressionAddedAt, verified.regressionAddedAt);
  for (const key of [
    'cause',
    'repair',
    'diagnosedAt',
    'verifiedAt',
    'recheckRequestId',
    'recheckSources',
    'verificationNote',
  ])
    assert.equal(reopened[key], null, key);
  await admin('POST', exportUrl, exportInput, 409);
  await admin('POST', permissionUrl, permissionInput, 409);
  await admin(
    'POST',
    `${api}/${id}/diagnosis`,
    {
      revision: verified.revision,
      cause: 'retrieval',
      repair: '旧页面保存',
    },
    409,
  );
});
