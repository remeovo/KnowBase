const assert = require('node:assert/strict');
const { fixture, upload, publish, remove } = require('./fixtures.cjs');
const { eventually } = require('./environment.cjs');

function register(ctx) {
  ctx.scenario(
    'document-release-keeps-old-policy-until-all-three-indexes-are-ready',
    async () => {
      const { actors, env } = ctx;
      const { owner, admin, reader } = actors;
      const f = fixture('travel-policy');
      const policy = (amount, edition) =>
        `GateSeed-${f.token} links GateTarget-${edition}-${f.token}. 差旅报销上限是 ${amount} 元。 policy${edition}${f.token}`;
      f.text = policy(500, 'old');
      const original = await publish(ctx, await upload(ctx, f));
      const docPath = `/documents/${original.id}`;
      const releasePath = docPath + '/release';
      const read = async () => (await owner('GET', releasePath)).release;
      const question = `${f.token} 的差旅报销上限是多少？`;
      const graphPath = `/graph/search?query=GateSeed-${f.token}&maxHops=2&limit=10`;
      const heads = () =>
        env.source.query(
          'SELECT pipeline, version, generation FROM kh_index_head WHERE document_id=$1 ORDER BY pipeline',
          [original.id],
        );
      const oldHeads = await heads();
      const probe = async (edition, amount, version) => {
        const [document, search, graph, answer] = await Promise.all([
          reader('GET', docPath),
          reader('GET', '/search/documents?keyword=' + f.token),
          reader('GET', graphPath),
          reader('POST', '/rag/answer', { question, topK: 5 }, 201),
        ]);
        assert.equal(document.version, version);
        assert.ok(document.content.markdown.includes(`${amount} 元`));
        assert.equal(search.items.length, 1);
        assert.ok(graph.items.length > 0);
        assert.ok(
          graph.items.every((path) =>
            path.relations.every((edge) => edge.documentVersion === version),
          ),
        );
        assert.ok(
          JSON.stringify(graph.items).includes(
            `GateTarget-${edition}-${f.token}`,
          ),
        );
        assert.equal(answer.status, 'answered');
        assert.ok(answer.answer.includes(`${amount} 元`));
        assert.ok(answer.citations.length > 0);
        assert.ok(
          answer.citations.every((item) => item.documentVersion === version),
        );
        assert.ok(
          !JSON.stringify(answer).includes(`${amount === 500 ? 800 : 500} 元`),
        );
        return answer;
      };
      const saveRevision = (baseVersion, text, contentId) =>
        owner('PUT', releasePath, { markdown: text, baseVersion, contentId });
      const submit = (candidate) =>
        owner(
          'POST',
          releasePath + '/submit',
          { contentId: candidate.contentId },
          204,
        );
      const review = (candidate, approved, reason) =>
        admin(
          'POST',
          releasePath + '/review',
          { contentId: candidate.contentId, approved, reason },
          204,
        );
      const approve = (candidate) => review(candidate, true);

      await probe('old', 500, original.version);
      assert.equal(await read(), null);
      await reader('GET', releasePath, undefined, 403);
      await reader('GET', '/documents/releases/pending', undefined, 403);
      await reader(
        'PUT',
        releasePath,
        { markdown: policy(800, 'new'), baseVersion: original.version },
        403,
      );
      await owner(
        'PUT',
        releasePath,
        { markdown: '   ', baseVersion: original.version },
        400,
      );
      const rejected = await saveRevision(
        original.version,
        policy(750, 'rejected'),
      );
      await submit(rejected);
      await review(rejected, false, '核对差旅制度');
      assert.equal((await read()).rejectionReason, '核对差旅制度');
      const next = await saveRevision(
        original.version,
        policy(800, 'new'),
        rejected.contentId,
      );
      assert.equal(
        await env.db
          .collection('document_content')
          .countDocuments({ contentId: rejected.contentId }),
        0,
      );
      await owner(
        'POST',
        releasePath + '/submit',
        { contentId: rejected.contentId },
        409,
      );
      await submit(next);
      assert.deepEqual(
        (await admin('GET', '/documents/releases/pending')).map(({ id }) => id),
        [original.id],
      );
      await owner(
        'POST',
        releasePath + '/review',
        { contentId: next.contentId, approved: true },
        403,
      );
      await probe('old', 500, original.version);
      assert.deepEqual(await heads(), oldHeads);

      await env.arm(
        'policy-graph-build-failure',
        'graph.stage.before',
        'throw',
        { documentId: original.id, times: 3 },
      );
      await approve(next);
      await eventually(
        async () => {
          const pending = await read();
          if (
            !pending?.failedPipelines.includes('kg') ||
            pending.readyPipelines.length !== 2
          )
            return false;
          const dead = await env.source.query(
            `SELECT 1 FROM kh_pipeline_outbox WHERE routing_key='document.kg.rebuild.dead' AND body::jsonb->>'releaseContentId'=$1`,
            [next.contentId],
          );
          return dead.length === 1;
        },
        'failed graph build with both other pipelines staged',
        20000,
      );
      await probe('old', 500, original.version);
      assert.deepEqual(await heads(), oldHeads);

      await env.arm('policy-graph-promotion', 'activate.kg.before', 'pause', {
        documentId: original.id,
      });
      await admin(
        'POST',
        releasePath + '/retry',
        { contentId: next.contentId },
        204,
      );
      await env.paused('policy-graph-promotion');
      try {
        await probe('old', 500, original.version);
        assert.deepEqual(await heads(), oldHeads);
      } finally {
        await env.release('policy-graph-promotion');
      }
      await env.published(original.id, next.version);
      const answer = await probe('new', 800, next.version);
      assert.equal(await read(), null);
      assert.ok(
        (await heads()).every(
          (head, i) => head.generation !== oldHeads[i].generation,
        ),
      );

      const abandoned = await saveRevision(
        next.version,
        policy(900, 'abandoned'),
      );
      await submit(abandoned);
      await env.arm(
        'policy-withdraw-in-flight',
        'activate.kg.before',
        'pause',
        { documentId: original.id },
      );
      await approve(abandoned);
      await env.paused('policy-withdraw-in-flight');
      try {
        await admin(
          'POST',
          releasePath + '/withdraw',
          { version: original.version },
          409,
        );
        await owner(
          'POST',
          releasePath + '/withdraw',
          { version: next.version },
          403,
        );
        await admin(
          'POST',
          releasePath + '/withdraw',
          { version: next.version },
          204,
        );
        await reader('GET', docPath, undefined, 403);
        assert.deepEqual((await reader('GET', graphPath)).items, []);
        assert.deepEqual(
          (await reader('GET', '/search/documents?keyword=' + f.token)).items,
          [],
        );
        const refused = await reader(
          'POST',
          '/rag/answer',
          { question, topK: 5 },
          201,
        );
        assert.equal(refused.status, 'insufficient');
        assert.deepEqual(refused.citations, []);
        assert.ok(
          answer.citations.every(
            ({ documentVersion }) => documentVersion === next.version,
          ),
        );
      } finally {
        await env.release('policy-withdraw-in-flight');
      }
      await eventually(async () => {
        const [attempt] = await env.source.query(
          `SELECT state FROM kh_index_build_progress WHERE content_id=$1 AND pipeline='kg' ORDER BY started_at DESC LIMIT 1`,
          [abandoned.contentId],
        );
        return attempt?.state === 'superseded';
      }, 'late worker rejected after withdrawal');
      assert.equal(await read(), null);
      assert.ok(
        (await heads()).every(({ version }) => version === next.version),
      );
      await remove(ctx, original);
      return {
        oldPolicy: 500,
        newPolicy: 800,
        oldVersionServedAtAllThreePreCutoverChecks: true,
        staleCitationsAfterCutover: 0,
        unauthorizedLookupsAfterWithdrawal: 0,
        lateWorkerRejected: true,
      };
    },
  );
}

module.exports = { register };
