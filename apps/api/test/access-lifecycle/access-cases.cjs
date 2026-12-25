const assert = require('node:assert/strict');
const { fixture, upload, publish, remove } = require('./fixtures.cjs');
const actorsList = [
  'admin',
  'owner',
  'reader',
  'outsider',
  'allowed',
  'no-team',
];

async function probe(ctx, doc, f, name, canRead, canSearch) {
  const api = ctx.actors[name];
  const route = '/documents/' + doc.id;
  const detail = await api('GET', route, undefined, canRead ? 200 : 403);
  if (canRead) assert.ok(detail.content.markdown.includes(f.secret));
  await api('GET', route + '/evidence', undefined, canRead ? 200 : 403);
  const bytes = await api(
    'GET',
    '/storage/object?key=' + encodeURIComponent(doc.storageKey),
    undefined,
    canRead ? 200 : 403,
  );
  if (canRead) assert.ok(bytes.toString().includes(f.originalSecret));
  for (const [method, endpoint, data] of [
    ['GET', '/documents?keyword=' + f.token],
    ['GET', '/search/documents?keyword=' + f.token],
    ['POST', '/search/semantic', { query: f.token, topK: 5 }],
    ['POST', '/search/hybrid', { query: f.token, topK: 5 }],
    ['GET', '/graph/search?query=GateSeed-' + f.token + '&maxHops=2&limit=10'],
  ]) {
    const result = await api(
      method,
      endpoint,
      data,
      method === 'POST' ? 201 : 200,
    );
    const visible = endpoint.startsWith('/documents?') ? canRead : canSearch;
    assert.equal(result.items.length > 0, visible, name + ': ' + endpoint);
    if (!visible) assert.ok(!JSON.stringify(result).includes(f.secret));
  }
  const question = f.token + ' ' + name + ' 规则';
  const answer = await api('POST', '/rag/answer', { question, topK: 5 }, 201);
  // An explicitly named visible draft is not a searchable source yet.
  // Readers without document access must still receive only insufficiency.
  const namedUnpublished =
    canRead && doc.status !== 'PUBLISHED' && question.includes(doc.title);
  assert.equal(
    answer.status,
    canSearch ? 'answered' : namedUnpublished ? 'updating' : 'insufficient',
  );
  const trace = await ctx.env.trace(question);
  if (canSearch) {
    assert.ok(answer.contexts.every((x) => x.documentId === doc.id));
    assert.ok(answer.citations.length > 0);
    assert.ok(trace.models.length > 0);
    assert.ok(trace.models[0].prompt.includes(f.secret));
    assert.ok(
      trace.recalls.every((x) => x.items.every((i) => i.documentId === doc.id)),
    );
  } else {
    assert.deepEqual(answer.contexts, []);
    assert.deepEqual(answer.citations, []);
    assert.deepEqual(trace.models, []);
    assert.ok(
      trace.recalls.every(
        (x) =>
          x.rawCandidates.length === 0 && x.eligibleCandidates.length === 0,
      ),
    );
  }
}
function register(ctx) {
  ctx.scenario(
    'mixed-documents-hide-private-candidates-and-shared-graph-branches',
    async () => {
      const publicFixture = fixture('mixed-public');
      const privateFixture = fixture('mixed-private');
      const seed = 'GateSeed-shared-' + publicFixture.token;
      publicFixture.text = `${seed} links GateTarget-${publicFixture.token}. ${publicFixture.secret}: 731 units.`;
      privateFixture.text = `${seed} links GateTarget-${privateFixture.token}. ${privateFixture.secret}: 947 units.`;
      const publicDoc = await publish(ctx, await upload(ctx, publicFixture));
      const privateDoc = await publish(
        ctx,
        await upload(ctx, privateFixture, 'PRIVATE'),
      );
      const graph = await ctx.actors.reader(
        'GET',
        '/graph/search?query=' + seed + '&maxHops=3&limit=20',
      );
      assert.ok(graph.items.length > 0);
      assert.ok(
        graph.items.every((p) =>
          p.relations.every((r) => r.documentId === publicDoc.id),
        ),
      );
      assert.ok(
        !JSON.stringify(graph).includes('GateTarget-' + privateFixture.token),
      );
      const question = seed + ' 关系';
      const answer = await ctx.actors.reader(
        'POST',
        '/rag/answer',
        { question, topK: 10 },
        201,
      );
      assert.equal(answer.status, 'answered');
      assert.ok(answer.contexts.every((x) => x.documentId === publicDoc.id));
      const trace = await ctx.env.trace(question);
      assert.ok(
        trace.selected.some((x) => x.sources.includes('graph')),
        'Exercise a nonempty graph supplement',
      );
      assert.ok(
        trace.recalls.every((r) =>
          r.rawCandidates.every((c) => c.documentId === publicDoc.id),
        ),
      );
      assert.ok(
        !JSON.stringify({ answer, trace }).includes(privateFixture.secret),
      );
      assert.ok(!JSON.stringify({ answer, trace }).includes(privateDoc.id));
      await remove(ctx, publicDoc);
      await remove(ctx, privateDoc);
      return {
        coexistingDocuments: 2,
        sharedEntityGraph: true,
        hiddenCandidatesOrBranches: 0,
        deletionCleanup: true,
      };
    },
  );
  ctx.scenario(
    'organization-team-transfer-updates-documents-search-and-answers',
    async () => {
      const { admin, reader } = ctx.actors;
      const old = fixture('old-team');
      const next = fixture('new-team');
      const nextTeam = next.token;
      const memberPath = '/organization/members/' + ctx.users.reader;
      assert.equal((await reader('GET', '/auth/me')).team, 'quality');
      try {
        await admin('POST', '/organization/teams', { name: nextTeam }, 201);
        const oldDoc = await publish(ctx, await upload(ctx, old, 'TEAM'));
        await probe(ctx, oldDoc, old, 'reader', true, true);

        const question = old.token + ' during team transfer';
        const barrier = 'organization-transfer-access-check';
        await ctx.env.arm(barrier, 'answer.access.before', 'pause', {
          documentId: question,
        });
        const pending = reader(
          'POST',
          '/rag/answer',
          { question, topK: 5 },
          409,
        );
        try {
          await ctx.env.paused(barrier);
          await admin('PATCH', memberPath, { team: nextTeam });
        } finally {
          await ctx.env.release(barrier);
          const blocked = await pending;
          assert.equal(blocked.code, 'ANSWER_SOURCE_CHANGED');
        }
        assert.deepEqual((await ctx.env.trace(question)).models, []);
        assert.equal((await reader('GET', '/auth/me')).team, nextTeam);
        await probe(ctx, oldDoc, old, 'reader', false, false);
        const nextDoc = await publish(
          ctx,
          await upload(ctx, next, 'TEAM', nextTeam),
        );
        await probe(ctx, nextDoc, next, 'reader', true, true);
        return {
          oldTeamRevoked: true,
          newTeamGranted: true,
          inFlightAnswerBlocked: true,
        };
      } finally {
        await admin('PATCH', memberPath, { team: 'quality' });
      }
    },
  );
  for (const [label, visibility, state, readers] of [
    ['private', 'PRIVATE', 'PUBLISHED', ['admin', 'owner']],
    ['team', 'TEAM', 'PUBLISHED', ['admin', 'owner', 'reader']],
    ['public', 'PUBLIC', 'PUBLISHED', actorsList],
    ['allow-list', 'PRIVATE', 'PUBLISHED', ['admin', 'owner', 'allowed']],
    ['team-restricted', 'TEAM', 'PUBLISHED', ['admin', 'owner']],
    ['draft', 'PUBLIC', 'DRAFT', ['admin', 'owner']],
    ['pending', 'PUBLIC', 'PENDING_REVIEW', ['admin', 'owner']],
    ['rejected', 'PUBLIC', 'REJECTED', ['admin', 'owner']],
  ])
    ctx.scenario('access-' + label, async () => {
      const f = fixture(label);
      let doc = await upload(ctx, f, visibility);
      // The API currently edits visibility only. Additional supported policy
      // fields are seeded in this isolated database, not exposed via a test API.
      if (label === 'allow-list' || label === 'team-restricted')
        await ctx.env.source.query(
          'UPDATE kh_document SET permissions=$2::jsonb WHERE id=$1',
          [
            doc.id,
            JSON.stringify({
              visibility,
              userIds: label === 'allow-list' ? [ctx.users.allowed] : [],
              teams: label === 'team-restricted' ? ['other'] : [],
            }),
          ],
        );
      if (state === 'PUBLISHED') doc = await publish(ctx, doc);
      else if (state !== 'DRAFT') {
        await ctx.actors.owner(
          'POST',
          '/documents/' + doc.id + '/submit-review',
          {},
          201,
        );
        if (state === 'REJECTED')
          await ctx.actors.admin(
            'POST',
            '/documents/' + doc.id + '/review',
            { approved: false, reason: 'Synthetic rejected fixture' },
            201,
          );
      }
      for (const name of actorsList)
        await probe(
          ctx,
          doc,
          f,
          name,
          readers.includes(name),
          state === 'PUBLISHED' && readers.includes(name),
        );
      await remove(ctx, doc);
      return {
        identities: actorsList.length,
        probesPerIdentity: 9,
        state,
        visibility,
        deletionCleanup: true,
      };
    });
}
module.exports = { register, probe };
