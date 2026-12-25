const assert = require('node:assert/strict');
const { fixture, upload, publish, remove, asset } = require('./fixtures.cjs');
const { eventually } = require('./environment.cjs');

function register(ctx) {
  ctx.scenario(
    'readers-cannot-mutate-or-publish-and-rejections-have-no-write-effects',
    async () => {
      const doc = await publish(
        ctx,
        await upload(ctx, fixture('write-denial')),
      );
      const route = '/documents/' + doc.id;
      const snapshot = async () => ({
        document: (
          await ctx.env.source.query('SELECT * FROM kh_document WHERE id=$1', [
            doc.id,
          ])
        )[0],
        outbox: (
          await ctx.env.source.query(
            "SELECT count(*)::int AS count FROM kh_pipeline_outbox WHERE body::jsonb->>'documentId'=$1",
            [doc.id],
          )
        )[0].count,
        bodies: await ctx.env.db
          .collection('document_content')
          .countDocuments({ documentId: doc.id }),
        tasks: (
          await ctx.env.source.query(
            'SELECT count(*)::int AS count FROM kh_document_parse_task WHERE document_id=$1',
            [doc.id],
          )
        )[0].count,
      });
      const before = await snapshot();
      for (const name of ['reader', 'outsider', 'allowed', 'no-team'])
        for (const [method, suffix, body] of [
          ['PATCH', '', { title: 'Unauthorized edit' }],
          ['PUT', '/content', { markdown: 'Unauthorized content' }],
          ['POST', '/submit-review', {}],
          ['POST', '/publish', {}],
          ['POST', '/reparse', {}],
          ['POST', '/rebuild-indexes', {}],
          ['DELETE', '', undefined],
        ])
          await ctx.actors[name](method, route + suffix, body, 403);
      assert.deepEqual(await snapshot(), before);
      await remove(ctx, doc);
      return {
        rejectedMutations: 28,
        metadataBodiesTasksAndOutboxUnchanged: true,
        deletionCleanup: true,
      };
    },
  );
  ctx.scenario(
    'candidate-and-historical-assets-remain-management-only',
    async () => {
      const f = fixture('artifacts');
      let doc = await upload(ctx, f);
      const historical = await asset(ctx.env, doc, doc.contentId, 'historical');
      await ctx.actors.owner('PUT', '/documents/' + doc.id + '/content', {
        markdown: f.text + ' Current revision.',
      });
      doc = await ctx.actors.owner('GET', '/documents/' + doc.id);
      const adopted = await asset(ctx.env, doc, doc.contentId, 'adopted');
      doc = await publish(ctx, doc);
      const route = '/documents/' + doc.id;
      const { taskId } = await ctx.actors.owner(
        'POST',
        route + '/reparse',
        {},
        202,
      );
      await eventually(
        async () => (await ctx.env.task(doc.id))?.state === 'needs_review',
        'reparse candidate',
      );
      const task = await ctx.env.task(doc.id);
      const candidate = await asset(ctx.env, doc, task.content_id, 'candidate');
      for (const name of ['reader', 'outsider', 'allowed', 'no-team']) {
        const api = ctx.actors[name];
        await api('GET', '/storage/object?key=' + encodeURIComponent(adopted));
        for (const key of [historical, candidate]) {
          await api(
            'GET',
            '/storage/object?key=' + encodeURIComponent(key),
            undefined,
            403,
          );
          await api(
            'GET',
            '/storage/access?key=' + encodeURIComponent(key),
            undefined,
            403,
          );
        }
        await api('GET', route + '/parse-drafts/' + taskId, undefined, 403);
        await api(
          'GET',
          route + '/evidence?draftTaskId=' + taskId,
          undefined,
          403,
        );
      }
      for (const name of ['owner', 'admin']) {
        for (const key of [historical, adopted, candidate])
          await ctx.actors[name](
            'GET',
            '/storage/object?key=' + encodeURIComponent(key),
          );
        await ctx.actors[name]('GET', route + '/parse-drafts/' + taskId);
        await ctx.actors[name](
          'GET',
          route + '/evidence?draftTaskId=' + taskId,
        );
      }
      await ctx.actors.reader(
        'GET',
        route + '/evidence?draftTaskId=invalid',
        undefined,
        400,
      );
      await ctx.actors.owner(
        'POST',
        route + '/parse-review',
        {
          taskId,
          accept: false,
          acknowledgeIssues: false,
          note: 'Keep adopted revision',
        },
        201,
      );
      assert.equal(
        (await ctx.actors.owner('GET', route)).contentId,
        doc.contentId,
      );
      await remove(ctx, doc, [historical, adopted, candidate]);
      return {
        publishedReaders: 4,
        managementIdentities: 2,
        assetKinds: 3,
        draftEvidenceDenied: true,
        deletionCleanup: true,
      };
    },
  );

  ctx.scenario(
    'storage-ticket-is-scoped-and-rechecks-current-document-access',
    async () => {
      const f = fixture('ticket');
      const doc = await publish(ctx, await upload(ctx, f));
      const route = '/documents/' + doc.id;
      const ticket = await ctx.actors.reader(
        'GET',
        '/storage/access?key=' + encodeURIComponent(doc.storageKey),
      );
      assert.equal((await fetch(ticket.url)).status, 200);
      const wrongKey = new URL(ticket.url);
      wrongKey.searchParams.set('key', `assets/${doc.id}/guessed.txt`);
      assert.equal((await fetch(wrongKey)).status, 401);
      const scopedToken = new URL(ticket.url).searchParams.get('ticket');
      assert.equal(
        (
          await fetch(ctx.env.baseUrl + '/api/v1/documents', {
            headers: { Authorization: 'Bearer ' + scopedToken },
          })
        ).status,
        401,
      );
      await ctx.actors.owner('PATCH', route, { visibility: 'PRIVATE' });
      assert.equal((await fetch(ticket.url)).status, 403);
      await ctx.actors.reader(
        'GET',
        '/storage/access?key=' + encodeURIComponent(doc.storageKey),
        undefined,
        403,
      );
      await remove(ctx, doc);
      assert.equal((await fetch(ticket.url)).status, 403);
      return {
        wrongKey: 401,
        wrongPurpose: 401,
        afterRevocation: 403,
        afterDeletion: 403,
        deletionCleanup: true,
      };
    },
  );

  ctx.scenario(
    'existing-JWT-and-ticket-use-current-active-user-and-team',
    async () => {
      const doc = await publish(
        ctx,
        await upload(ctx, fixture('identity'), 'TEAM'),
      );
      const route = '/documents/' + doc.id;
      const ticket = await ctx.actors.reader(
        'GET',
        '/storage/access?key=' + encodeURIComponent(doc.storageKey),
      );
      const membership = '/organization/members/' + ctx.users.reader;
      try {
        await ctx.actors.admin('PATCH', membership, { team: 'other' });
        await ctx.actors.reader('GET', route, undefined, 403);
        assert.equal((await fetch(ticket.url)).status, 403);
        await ctx.actors.admin('PATCH', membership, { team: 'quality' });
        await ctx.actors.reader('GET', route);
        assert.equal((await fetch(ticket.url)).status, 200);
        await ctx.env.source.query(
          'UPDATE kh_user SET active=false WHERE id=$1',
          [ctx.users.reader],
        );
        await ctx.actors.reader('GET', route, undefined, 401);
        assert.equal((await fetch(ticket.url)).status, 401);
      } finally {
        await ctx.env.source.query(
          'UPDATE kh_user SET active=true WHERE id=$1',
          [ctx.users.reader],
        );
        await ctx.actors.admin('PATCH', membership, { team: 'quality' });
      }
      await remove(ctx, doc);
      return {
        changedTeam: 403,
        inactiveUser: 401,
        originalJWTReused: true,
        deletionCleanup: true,
      };
    },
  );
}
module.exports = { register };
