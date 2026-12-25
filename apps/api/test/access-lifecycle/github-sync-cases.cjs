const assert = require('node:assert/strict');
const { findSource, readCitation, remove } = require('./fixtures.cjs');

const firstCommit = 'a'.repeat(40);
const secondCommit = 'b'.repeat(40);
const deletedCommit = 'c'.repeat(40);
const oldBlob = '1'.repeat(40);
const newBlob = '2'.repeat(40);

async function publishTravelTopic({ admin, owner, reader }, document, amount) {
  const citation = await findSource(owner, document, 'SyncTravel');
  const text = `差旅上限为 ${amount} 元。`;
  const { id } = await owner(
    'POST',
    '/wiki/pages',
    {
      title: '差旅报销专题',
      sections: [{ heading: '报销上限', text, citations: [citation] }],
    },
    201,
  );
  const path = `/wiki/pages/${id}`;
  const { stateVersion } = await admin('GET', path + '?view=draft');
  await admin('POST', path + '/publish', { stateVersion }, 201);

  async function verify() {
    const page = await reader('GET', path);
    assert.equal(page.sections[0].text, text);
    assert.deepEqual(page.sections[0].citations, [citation]);
    assert.ok((await readCitation(reader, citation)).excerpt.includes(text));
  }
  await verify();
  return { id, path, citation, verify };
}

function register(ctx) {
  ctx.scenario(
    'github-markdown-sync-is-incremental-and-reuses-document-release',
    async () => {
      const { actors, env } = ctx;
      const route = '/organization/github-markdown';
      const sync = () => actors.admin('POST', route + '/sync', {}, 201);
      const receipts = async (expected) =>
        assert.equal((await env.command('stats')).githubDownloads, expected);
      const fixture = (commit, blob, amount) =>
        env.command('github-snapshot', {
          snapshot: {
            commit,
            files: blob ? [{ path: 'docs/sync-travel.md', blob }] : [],
          },
          blobs: blob
            ? { [blob]: `# SyncTravel\n\nSyncTravel 差旅上限为 ${amount} 元。` }
            : {},
        });
      const answer = () =>
        actors.reader(
          'POST',
          '/rag/answer',
          { question: 'SyncTravel 的差旅上限是多少？', topK: 5 },
          201,
        );
      await actors.reader('GET', route, undefined, 403);
      await actors.reader('POST', route + '/sync', {}, 403);
      await actors.admin('POST', route, { repository: 'abc/../secret' }, 400);
      await actors.admin(
        'POST',
        route,
        { repository: 'fixture/travel', directory: '../docs' },
        400,
      );
      await actors.admin(
        'POST',
        route,
        { repository: 'fixture/travel', directory: 'docs' },
        201,
      );
      await fixture(firstCommit, oldBlob, 500);
      assert.equal((await sync()).imported, 1);
      await receipts(1);
      const [document] = (
        await actors.admin('GET', '/documents?keyword=sync-travel')
      ).items;
      const docPath = `/documents/${document.id}`;
      assert.equal(document.status, 'PENDING_REVIEW');
      await actors.reader('GET', docPath, undefined, 403);
      assert.equal((await sync()).unchanged, 1);
      assert.equal(
        (await actors.admin('GET', '/documents?keyword=sync-travel')).total,
        1,
      );
      await receipts(1);
      await fixture(secondCommit, newBlob, 800);
      assert.deepEqual((await sync()).conflicts, ['docs/sync-travel.md']);
      await receipts(2);
      await actors.admin('POST', docPath + '/review', { approved: true }, 201);
      await env.published(document.id, document.version);
      assert.ok((await answer()).answer.includes('500 元'));
      const oldTopic = await publishTravelTopic(actors, document, 500);
      assert.equal((await sync()).updated, 1);
      await receipts(3);
      assert.equal((await sync()).unchanged, 1);
      await receipts(3);
      const { release } = await actors.admin('GET', docPath + '/release');
      assert.equal(release.state, 'PENDING_REVIEW');
      const verifySearchAndAnswer = async (version, amount) => {
        const { items } = await actors.reader(
          'GET',
          '/search/documents?keyword=SyncTravel',
        );
        assert.deepEqual(
          items.map(({ id, version }) => ({ id, version })),
          [{ id: document.id, version }],
        );
        const result = await answer();
        assert.ok(result.answer.includes(`${amount} 元`));
        assert.ok(result.citations.length > 0);
        assert.ok(
          result.citations.every(
            (citation) => citation.documentVersion === version,
          ),
        );
      };
      const beforeSwitch = async () => {
        await oldTopic.verify();
        const reviews = await actors.admin('GET', '/wiki/source-reviews');
        assert.ok(!reviews.items.some((item) => item.pageId === oldTopic.id));
        await verifySearchAndAnswer(document.version, 500);
      };
      await beforeSwitch();
      await env.arm('synced-source-promotion', 'activate.kg.before', 'pause', {
        documentId: document.id,
      });
      try {
        await actors.admin(
          'POST',
          docPath + '/release/review',
          { contentId: release.contentId, approved: true },
          204,
        );
        await env.paused('synced-source-promotion');
        await beforeSwitch();
      } finally {
        await env.release('synced-source-promotion');
      }
      await env.published(document.id, release.version);
      await verifySearchAndAnswer(release.version, 800);
      await actors.reader('GET', oldTopic.path, undefined, 404);
      await readCitation(actors.reader, oldTopic.citation, 409);
      const reviews = await actors.admin('GET', '/wiki/source-reviews');
      const task = reviews.items.find((item) => item.pageId === oldTopic.id);
      assert.deepEqual(task?.reasons, ['revision_changed']);
      assert.equal(task.view, 'published');
      assert.equal(task.revision, 1);
      assert.ok(!JSON.stringify(task).includes('差旅报销专题'));
      const currentDocument = await actors.reader('GET', docPath);
      const newTopic = await publishTravelTopic(actors, currentDocument, 800);
      const readerCatalog = async () =>
        (await actors.reader('GET', '/wiki/pages')).items;
      assert.ok((await readerCatalog()).some(({ id }) => id === newTopic.id));
      await env.source.query(
        `UPDATE kh_document SET permissions = jsonb_set(permissions, '{visibility}', '"PRIVATE"') WHERE id=$1`,
        [document.id],
      );
      try {
        await actors.reader('GET', newTopic.path, undefined, 404);
        await readCitation(actors.reader, newTopic.citation, 403);
        assert.ok(
          (await readerCatalog()).every(
            ({ id }) => ![oldTopic.id, newTopic.id].includes(id),
          ),
        );
        await actors.admin('GET', newTopic.path);
      } finally {
        await env.source.query(
          `UPDATE kh_document SET permissions = jsonb_set(permissions, '{visibility}', '"PUBLIC"') WHERE id=$1`,
          [document.id],
        );
      }
      await newTopic.verify();
      await env.command('github-snapshot', {
        snapshot: { failure: true },
        blobs: {},
      });
      await actors.admin('POST', route + '/sync', {}, 502);
      assert.ok((await answer()).answer.includes('800 元'));
      await fixture(deletedCommit, null, 0);
      assert.equal((await sync()).withdrawn, 1);
      await actors.reader('GET', docPath, undefined, 403);
      await actors.reader('GET', newTopic.path, undefined, 404);
      await actors.admin('POST', docPath + '/submit-review', {}, 422);
      assert.deepEqual(
        (await actors.reader('GET', '/search/documents?keyword=SyncTravel'))
          .items,
        [],
      );
      assert.equal((await answer()).status, 'insufficient');
      assert.equal((await sync()).withdrawn, 0);
      await receipts(3);
      await fixture(secondCommit, newBlob, 800);
      assert.equal((await sync()).updated, 1);
      await receipts(4);
      assert.equal(
        (await actors.admin('GET', docPath)).status,
        'PENDING_REVIEW',
      );
      await actors.admin('POST', docPath + '/review', { approved: true }, 201);
      const restored = await actors.admin('GET', docPath);
      await env.published(restored.id, restored.version);
      assert.equal(restored.id, document.id);
      assert.ok((await answer()).answer.includes('800 元'));
      assert.equal(
        (await actors.admin('GET', route)).source.lastResult.updated,
        1,
      );
      await remove(ctx, restored, [], actors.admin);
      return {
        initialImports: 1,
        unchangedBlobDownloads: 0,
        approvedUpdateVersion: release.version,
        pendingReviewPreserved: true,
        failedListingKeptPublished: true,
        wikiCitationCurrentUntilPromotion: true,
        wikiQueuedForReviewAfterPromotion: true,
        wikiHiddenAfterSourceRevocation: true,
        removedAndRestoredSameDocument: true,
      };
    },
  );
}

module.exports = { register };
