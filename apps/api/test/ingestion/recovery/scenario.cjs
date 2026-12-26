const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { BSON } = require('mongoose').mongo;
const { Workbook } = require('exceljs');
const {
  fixture,
  upload,
  publish,
  remove,
  asset,
} = require('../../access-lifecycle/fixtures.cjs');
const { MESSAGE_ROUTING_KEYS } = require('../../delivery/runtime.cjs');
const { eventually } = require('../../access-lifecycle/environment.cjs');
const { active, upgrade } = require('../release/workflow.cjs');
const { objectSnapshot, sha } = require('./archive.cjs');

const rebuildRoutes = [
  MESSAGE_ROUTING_KEYS.SEARCH_INDEX,
  MESSAGE_ROUTING_KEYS.RAG_REBUILD,
  MESSAGE_ROUTING_KEYS.KG_REBUILD,
];
const tables = [
  'kh_user',
  'kh_answer_request_budget',
  'kh_workspace_answer_budget',
  'kh_document',
  'kh_document_parse_task',
  'kh_pipeline_outbox',
  'kh_pipeline_receipt',
  'kh_index_head',
  'kh_index_build_progress',
  'kh_index_generation_retention',
  'kh_index_upgrade_plan',
  'kh_index_upgrade_item',
  'kh_index_upgrade_task',
  'kh_index_upgrade_attempt',
];

async function snapshot(env) {
  const state = {};
  for (const table of tables) {
    const rows = await env.source.query(
      'SELECT to_jsonb(t)::text AS data FROM ' + table + ' t ORDER BY 1',
    );
    state[table] = { count: rows.length, sha256: sha(JSON.stringify(rows)) };
  }
  const names = (await env.db.listCollections({}, { nameOnly: true }).toArray())
    .map(({ name }) => name)
    .sort();
  for (const name of names) {
    const rows = await env.db
      .collection(name)
      .find()
      .sort({ _id: 1 })
      .toArray();
    state[name] = {
      count: rows.length,
      sha256: sha(BSON.EJSON.stringify(rows, { relaxed: false })),
    };
  }
  state.objects = await objectSnapshot(env);
  return state;
}

async function context(env) {
  const actors = {};
  for (const role of ['owner', 'admin', 'reader', 'outsider'])
    actors[role] = await env.login(role);
  return { env, actors };
}

async function seedDraft(ctx) {
  const book = new Workbook();
  const sheet = book.addWorksheet('Recovery');
  sheet.addRow(['Depot', 'Stock']);
  sheet.addRow(['Fern Harbor', 731]);
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const form = new FormData();
  form.set('file', new Blob([bytes]), 'draft-stock.xlsx');
  form.set('title', 'Draft stock');
  const created = await ctx.actors.owner('POST', '/documents', form, 201);
  const draft = await ctx.env.ready(ctx.actors.owner, created.id);
  const evidence = await ctx.actors.owner(
    'GET',
    '/documents/' + draft.id + '/evidence',
  );
  assert.equal(evidence.contentId, draft.contentId);
  assert.ok(evidence.items.length > 0);
  return { draft, draftEvidence: evidence, draftSha256: sha(bytes) };
}

async function seed(ctx) {
  const { env, actors } = ctx;
  const sample = fixture('restore-team');
  let published = await publish(ctx, await upload(ctx, sample, 'TEAM'));
  const oldVersion = published.version;
  const historical = await asset(
    env,
    published,
    published.contentId,
    'history',
  );
  const route = '/documents/' + published.id;
  await actors.owner('PUT', route + '/content', {
    markdown: sample.text + ' Current revision.',
  });
  published = await actors.owner('GET', route);
  assert.ok(published.version > oldVersion);
  const adopted = await asset(env, published, published.contentId, 'current');
  published = await publish(ctx, published);
  const { taskId } = await actors.owner('POST', route + '/reparse', {}, 202);
  await eventually(
    async () => (await env.task(published.id))?.state === 'needs_review',
    'candidate ready',
  );
  const candidate = await asset(
    env,
    published,
    (await env.task(published.id)).content_id,
    'candidate',
  );
  const draftState = await seedDraft(ctx);
  const deleted = await publish(
    ctx,
    await upload(ctx, fixture('restore-deleted')),
  );
  const batch = await upgrade(env, [
    {
      ...published,
      bodySha256: sha(published.content.markdown),
      sourceSha256: sha(sample.text),
    },
  ]);
  await remove(ctx, deleted);

  const replayRows = await env.source.query(
    `SELECT event_id, routing_key, body, attempt FROM kh_pipeline_outbox
     WHERE routing_key=ANY($1) AND (
       (body::jsonb->>'documentId'=$2 AND body::jsonb->>'version'=$3)
       OR (body::jsonb->>'documentId'=$4 AND body::jsonb->>'version'=$5)
     ) ORDER BY routing_key,event_id`,
    [
      rebuildRoutes,
      published.id,
      String(oldVersion),
      deleted.id,
      String(deleted.version),
    ],
  );
  assert.equal(replayRows.length, 6);
  return {
    sample,
    published,
    ...draftState,
    deleted,
    batch,
    taskId,
    historical,
    adopted,
    candidate,
    replayRows,
    heads: await active(env, published.id, published.version),
  };
}

async function validate(ctx, data) {
  const { actors } = ctx;
  const {
    sample,
    published,
    draft,
    deleted,
    taskId,
    historical,
    adopted,
    candidate,
  } = data;
  const route = '/documents/' + published.id;
  const current = await actors.reader('GET', route);
  assert.equal(current.contentId, published.contentId);
  assert.equal(current.version, published.version);
  assert.equal(current.content.markdown, sample.text + ' Current revision.');
  const evidence = await actors.reader('GET', route + '/evidence');
  assert.equal(evidence.contentId, published.contentId);
  const read = (actor, key, status) =>
    actors[actor](
      'GET',
      '/storage/object?key=' + encodeURIComponent(key),
      undefined,
      status,
    );
  assert.equal(
    (await read('reader', published.storageKey, 200)).toString(),
    sample.text,
  );
  assert.equal(
    (await read('reader', adopted, 200)).toString(),
    'Synthetic asset current',
  );
  for (const [key, label] of [
    [historical, 'history'],
    [candidate, 'candidate'],
  ]) {
    assert.equal(
      (await read('owner', key, 200)).toString(),
      'Synthetic asset ' + label,
    );
    await read('reader', key, 403);
  }
  await read('outsider', published.storageKey, 403);
  await actors.outsider('GET', route, undefined, 403);
  const parseDraft = route + '/parse-drafts/' + taskId;
  await actors.owner('GET', parseDraft);
  await actors.owner('GET', route + '/evidence?draftTaskId=' + taskId);
  await actors.reader('GET', parseDraft, undefined, 403);
  await actors.reader(
    'GET',
    route + '/evidence?draftTaskId=' + taskId,
    undefined,
    403,
  );
  const restoredDraft = await actors.owner('GET', '/documents/' + draft.id);
  assert.equal(restoredDraft.status, 'DRAFT');
  assert.deepEqual(restoredDraft.content, draft.content);
  const restoredEvidence = await actors.owner(
    'GET',
    '/documents/' + draft.id + '/evidence',
  );
  assert.deepEqual(restoredEvidence, data.draftEvidence);
  assert.equal(
    sha(await read('owner', draft.storageKey, 200)),
    data.draftSha256,
  );
  await actors.reader(
    'GET',
    '/documents/' + draft.id + '/evidence',
    undefined,
    403,
  );
  await actors.reader('GET', '/documents/' + draft.id, undefined, 403);
  await actors.owner('GET', '/documents/' + deleted.id, undefined, 404);
  await read('owner', deleted.storageKey, 403);

  for (const [method, endpoint, body] of [
    ['GET', '/search/documents?keyword=' + sample.token],
    ['POST', '/search/hybrid', { query: sample.token, topK: 5 }],
    [
      'GET',
      '/graph/search?query=GateSeed-' + sample.token + '&maxHops=2&limit=10',
    ],
  ]) {
    const status = method === 'POST' ? 201 : 200;
    const visible = await actors.reader(method, endpoint, body, status);
    assert.ok(visible.items.length, 'No restored result at ' + endpoint);
    assert.deepEqual(
      (await actors.outsider(method, endpoint, body, status)).items,
      [],
    );
  }
  const answer = await actors.reader(
    'POST',
    '/rag/answer',
    { question: sample.token, topK: 5 },
    201,
  );
  assert.equal(answer.status, 'answered');
  assert.ok(answer.citations.length > 0);
  assert.ok(answer.contexts.every((x) => x.documentId === published.id));
  const denied = await actors.outsider(
    'POST',
    '/rag/answer',
    { question: sample.token, topK: 5 },
    201,
  );
  assert.deepEqual(denied.contexts, []);
  assert.deepEqual(denied.citations, []);
}

async function replay(ctx, data, heads) {
  const { env } = ctx;
  const runtime = env.runtime();
  const newIds = [];
  for (const row of data.replayRows) {
    const freshId = randomUUID();
    for (const messageId of [row.event_id, freshId])
      await runtime.messages.publishRaw(row.routing_key, row.body, {
        messageId,
        attempt: row.attempt,
      });
    newIds.push(freshId);
  }
  await eventually(async () => {
    const [{ count }] = await env.source.query(
      "SELECT count(*)::int FROM kh_pipeline_receipt WHERE status='COMPLETED' AND event_id=ANY($1::varchar[])",
      [newIds],
    );
    return count === newIds.length;
  }, 'old messages handled with new delivery IDs');
  assert.deepEqual(
    await active(env, data.published.id, data.published.version),
    heads,
  );
  const deleted = await env.source.query(
    'SELECT * FROM kh_index_head WHERE document_id=$1',
    [data.deleted.id],
  );
  assert.equal(deleted.length, 3);
  assert.ok(deleted.every((head) => head.deleted && head.generation === null));
  return {
    originalDeliveryIds: data.replayRows.length,
    freshDeliveryIds: newIds.length,
  };
}

module.exports = { context, seed, snapshot, validate, replay };
