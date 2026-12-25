const assert = require('node:assert/strict');
const { remove } = require('./fixtures.cjs');

const firstCommit = 'a'.repeat(40);
const secondCommit = 'b'.repeat(40);
const deletedCommit = 'c'.repeat(40);
const oldBlob = '1'.repeat(40);
const newBlob = '2'.repeat(40);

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
      assert.equal((await sync()).updated, 1);
      await receipts(3);
      assert.equal((await sync()).unchanged, 1);
      await receipts(3);
      const { release } = await actors.admin('GET', docPath + '/release');
      assert.equal(release.state, 'PENDING_REVIEW');
      assert.ok((await answer()).answer.includes('500 元'));
      await actors.admin(
        'POST',
        docPath + '/release/review',
        { contentId: release.contentId, approved: true },
        204,
      );
      await env.published(document.id, release.version);
      assert.ok((await answer()).answer.includes('800 元'));
      await env.command('github-snapshot', {
        snapshot: { failure: true },
        blobs: {},
      });
      await actors.admin('POST', route + '/sync', {}, 502);
      assert.ok((await answer()).answer.includes('800 元'));
      await fixture(deletedCommit, null, 0);
      assert.equal((await sync()).withdrawn, 1);
      await actors.reader('GET', docPath, undefined, 403);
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
        removedAndRestoredSameDocument: true,
      };
    },
  );
}

module.exports = { register };
