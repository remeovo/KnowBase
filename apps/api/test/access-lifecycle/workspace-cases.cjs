const assert = require('node:assert/strict');
const { fixture, upload, publish, remove } = require('./fixtures.cjs');
const { probe } = require('./access-cases.cjs');

function register(ctx) {
  ctx.scenario(
    'workspace-isolation-for-personal-and-two-organizations',
    async () => {
      const { env, actors } = ctx;
      const platform = actors.admin;
      const reader = await actors.reader('GET', '/auth/me');
      const owner = await actors.owner('GET', '/auth/me');
      const publicFixture = fixture('personal-only');
      const orgA = await platform(
        'POST',
        '/workspaces/organizations',
        { name: 'First organization', administrator: reader.username },
        201,
      );
      const orgB = await platform(
        'POST',
        '/workspaces/organizations',
        { name: 'Second organization', administrator: owner.username },
        201,
      );
      const workspaces = await actors.reader('GET', '/workspaces');
      const personal = workspaces.find(({ kind }) => kind === 'PERSONAL');
      assert.ok(personal);
      assert.ok(workspaces.some(({ id }) => id === orgA.id));
      assert.ok(!workspaces.some(({ id }) => id === orgB.id));
      const a = actors.reader.inWorkspace(orgA.id);
      const b = actors.owner.inWorkspace(orgB.id);
      const readerB = actors.reader.inWorkspace(orgB.id);
      const alone = actors.reader.inWorkspace(personal.id);
      await readerB('GET', '/documents', undefined, 403);
      await platform.inWorkspace(orgA.id)(
        'GET',
        '/documents',
        undefined,
        403,
      );
      await a('GET', '/index-upgrades', undefined, 403);
      await a('GET', '/workspaces/organizations', undefined, 403);
      await b(
        'POST',
        '/organization/members',
        { username: reader.username },
        201,
      );
      assert.equal((await readerB('GET', '/auth/me')).role, 'MEMBER');
      assert.equal((await a('GET', '/auth/me')).role, 'ADMIN');
      await readerB('GET', '/organization/members', undefined, 403);
      const memberPath = '/organization/members/' + reader.id;
      await b('PATCH', memberPath, { role: 'ADMIN' });
      await readerB('GET', '/organization/members');
      await b('PATCH', memberPath, { role: 'MEMBER' });
      await readerB('POST', '/organization/teams', { name: 'review' }, 403);
      await alone('GET', '/organization/members', undefined, 403);
      await a(
        'DELETE',
        '/organization/members/' + reader.id,
        undefined,
        409,
      );
      for (const account of [a, b])
        await account(
          'POST',
          '/organization/teams',
          { name: 'quality' },
          201,
        );
      await b('PATCH', '/organization/members/' + reader.id, {
        team: 'quality',
        evaluationMaintainer: true,
      });
      await a('GET', '/evaluation/files', undefined, 403);
      const cases = '/evaluation/files/cases.json';
      const pristine = await readerB('GET', cases);
      await readerB('PUT', cases, {
        revision: 0,
        content: pristine.content + ' ',
      });
      await a('PATCH', '/organization/members/' + reader.id, {
        evaluationMaintainer: true,
      });
      assert.equal((await a('GET', cases)).revision, 0);
      assert.equal((await readerB('GET', cases)).revision, 1);
      await b('PATCH', memberPath, { evaluationMaintainer: false });
      await readerB('GET', cases, undefined, 403);
      assert.equal((await a('GET', cases)).revision, 0);
      assert.equal((await a('GET', '/organization/members')).length, 1);
      const fixtureA = fixture('organization-a');
      const fixtureB = fixture('organization-b');
      const scope = (actor, selected = actor) => ({
        env,
        actors: { owner: actor, admin: actor, reader: selected },
      });
      const documents = [];
      const create = async (actor, input, visibility) => {
        const context = scope(actor);
        const draft = await upload(context, input, visibility);
        documents.push([context, draft]);
        return publish(context, draft);
      };
      try {
        const docA = await create(a, fixtureA, 'PUBLIC');
        const docB = await create(b, fixtureB, 'TEAM');
        const personalDoc = await create(alone, publicFixture, 'PRIVATE');
        await probe(scope(a), docA, fixtureA, 'reader', true, true);
        await probe(
          scope(b, readerB),
          docB,
          fixtureB,
          'reader',
          true,
          true,
        );
        await probe(
          scope(alone),
          personalDoc,
          publicFixture,
          'reader',
          true,
          true,
        );
        await a('GET', '/documents/' + docB.id, undefined, 403);
        await a(
          'PATCH',
          '/documents/' + docB.id,
          { title: 'Cross-space title' },
          403,
        );
        await a('POST', '/documents/' + docB.id + '/publish', {}, 403);
        await readerB('GET', '/documents/' + docA.id, undefined, 403);
        await a('GET', '/documents/' + personalDoc.id, undefined, 403);
        await alone('GET', '/documents/' + docA.id, undefined, 403);
        for (const [actor, foreign, input] of [
          [a, docB, fixtureB],
          [readerB, docA, fixtureA],
          [alone, docA, fixtureA],
        ]) {
          const list = await actor('GET', '/documents');
          assert.ok(!list.items.some(({ id }) => foreign.id === id));
          await actor(
            'GET',
            '/storage/access?key=' + encodeURIComponent(foreign.storageKey),
            undefined,
            403,
          );
          const keyword = await actor(
            'GET',
            '/search/documents?keyword=' + input.token,
          );
          const semantic = await actor(
            'POST',
            '/search/hybrid',
            { query: input.token, topK: 5 },
            201,
          );
          const graph = await actor(
            'GET',
            '/graph/search?query=GateSeed-' +
              input.token +
              '&maxHops=2&limit=10',
          );
          const question = input.token + ' cross-workspace';
          const answer = await actor(
            'POST',
            '/rag/answer',
            { question, topK: 5 },
            201,
          );
          const data = JSON.stringify({
            keyword,
            semantic,
            graph,
            answer,
            trace: await env.trace(question),
          });
          assert.ok(!data.includes(foreign.id));
          assert.ok(!data.includes(input.secret));
        }
        const question = fixtureB.token + ' feedback and revoke';
        const answer = await readerB(
          'POST',
          '/rag/answer',
          { question, topK: 5 },
          201,
        );
        const feedback = {
          receipt: answer.feedbackReceipt,
          question,
          category: 'answer_wrong',
          note: 'Fixture note',
        };
        await a('POST', '/answer-feedback', feedback, 400);
        const receipt = await readerB(
          'POST',
          '/answer-feedback',
          feedback,
          201,
        );
        assert.ok(
          (await b('GET', '/answer-feedback')).items.some(
            ({ id }) => id === receipt.id,
          ),
        );
        assert.ok(
          !(await a('GET', '/answer-feedback')).items.some(
            ({ id }) => id === receipt.id,
          ),
        );
        await a(
          'POST',
          `/answer-feedback/${receipt.id}/diagnosis`,
          { revision: 1, cause: 'materials', repair: 'wrong organization' },
          409,
        );
        const ticket = await readerB(
          'GET',
          '/storage/access?key=' + encodeURIComponent(docB.storageKey),
        );
        assert.equal(
          (
            await fetch(ticket.url, {
              headers: { 'X-Workspace-Id': orgA.id },
            })
          ).status,
          403,
        );
        assert.equal((await fetch(ticket.url)).status, 200);
        const pendingQuestion = fixtureB.token + ' revoke pending answer';
        const barrier = 'remove-organization-membership';
        await env.arm(barrier, 'answer.access.before', 'pause', {
          documentId: pendingQuestion,
        });
        const pending = readerB(
          'POST',
          '/rag/answer',
          { question: pendingQuestion, topK: 5 },
          409,
        );
        try {
          await env.paused(barrier);
          await b(
            'DELETE',
            '/organization/members/' + reader.id,
            undefined,
            204,
          );
        } finally {
          await env.release(barrier);
          assert.equal((await pending).code, 'ANSWER_SOURCE_CHANGED');
        }
        assert.deepEqual((await env.trace(pendingQuestion)).models, []);
        await readerB('GET', '/documents', undefined, 403);
        assert.equal((await fetch(ticket.url)).status, 403);
        await a('GET', '/documents/' + docA.id);
        return {
          isolatedSpaces: 3,
          separateDraftRevisions: true,
          crossSpaceFeedbackRejected: true,
          revokedTicketAndAnswer: true,
        };
      } finally {
        for (const [context, document] of documents)
          await remove(context, document);
      }
    },
  );
}

module.exports = { register };
