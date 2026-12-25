const assert = require('node:assert/strict');
const {
  fixture,
  publish,
  upload,
} = require('../../access-lifecycle/fixtures.cjs');
const { eventually } = require('../../access-lifecycle/environment.cjs');
const { active } = require('../release/workflow.cjs');
const { sha } = require('./archive.cjs');

const wikiTables = [
  'kh_wiki_page',
  'kh_wiki_revision',
  'kh_wiki_book',
  'kh_wiki_book_entry',
  'kh_wiki_ownership_transfer',
  'kh_wiki_source_review',
  'kh_wiki_review_schedule',
  'kh_workspace',
  'kh_workspace_member',
];

async function wikiDigests(env) {
  const digests = {};
  for (const table of wikiTables) {
    const rows = await env.source.query(
      'SELECT to_jsonb(row)::text AS data FROM ' + table + ' row ORDER BY 1',
    );
    digests[table] = { count: rows.length, sha256: sha(JSON.stringify(rows)) };
  }
  return digests;
}

async function seedWiki(ctx) {
  const { admin, owner } = ctx.actors;
  const sample = fixture('restore-wiki');
  const doc = await publish(ctx, await upload(ctx, sample, 'PRIVATE'));
  const heads = await active(ctx.env, doc.id, doc.version);
  const { generation } = heads.find(({ pipeline }) => pipeline === 'rag');
  const source = {
    documentId: doc.id,
    reference: {
      version: doc.version,
      contentId: doc.contentId,
      generation,
      chunkIndex: 0,
    },
  };
  const first = await admin(
    'POST',
    '/wiki/pages',
    {
      title: '模拟恢复手册说明',
      sections: [
        {
          heading: '负责人检查',
          text: '此处是原发布版。',
          citations: [source],
        },
      ],
    },
    201,
  );
  const second = await admin(
    'POST',
    '/wiki/pages',
    {
      title: '模拟恢复手册参考',
      sections: [
        {
          heading: '核对原文',
          text: '从团队材料查阅凭证。',
          citations: [source],
        },
      ],
    },
    201,
  );
  const pagePath = `/wiki/pages/${first.id}`;
  for (const id of [first.id, second.id])
    await admin('POST', `/wiki/pages/${id}/publish`, { stateVersion: 1 }, 201);
  for (const [offset, text] of [
    '此处是已归档的草稿。',
    '此处是未发布的修订。',
  ].entries())
    await admin(
      'POST',
      `${pagePath}/edit`,
      {
        stateVersion: 2 + offset,
        title: '模拟恢复手册说明（草稿）',
        sections: [{ sectionId: 1, heading: '负责人检查', text }],
      },
      201,
    );
  await admin(
    'POST',
    `${pagePath}/ownership`,
    { stateVersion: 4, username: 'acceptance-owner' },
    201,
  );
  const { id: bookId } = await admin(
    'POST',
    '/wiki/books',
    {
      title: '模拟恢复手册',
      description: '用于验证备份恢复后的阅读权限和原文引用。',
      pageIds: [second.id, first.id],
    },
    201,
  );
  const schedulePath = `/wiki/review-schedules/${first.id}`;
  const { today, stateVersion, scheduleVersion } = await owner(
    'GET',
    schedulePath,
  );
  await owner(
    'POST',
    `${schedulePath}/schedule`,
    { dueOn: today, stateVersion, scheduleVersion },
    201,
  );
  return {
    firstId: first.id,
    secondId: second.id,
    bookId,
    pagePath,
    schedulePath,
    source,
    sourceFact: sample.secret,
  };
}

async function readWiki(ctx, data) {
  const { admin, reader, owner, outsider } = ctx.actors;
  const {
    firstId,
    secondId,
    bookId,
    pagePath,
    schedulePath,
    source,
    sourceFact,
  } = data;
  const published = await owner('GET', `${pagePath}?view=published`);
  const draft = await owner('GET', `${pagePath}?view=draft`);
  assert.equal(published.revision, 1);
  assert.equal(draft.revision, 3);
  assert.deepEqual(published.sections[0].citations, [source]);
  const history = await owner('GET', `${pagePath}/versions`);
  assert.deepEqual(
    history.items.map(({ revision, status }) => [revision, status]),
    [
      [3, 'draft'],
      [2, 'archived'],
      [1, 'published'],
    ],
  );
  const archived = await owner('GET', `${pagePath}/versions/2`);
  const book = await owner('GET', `/wiki/books/${bookId}`);
  assert.deepEqual(
    book.pages.map(({ id }) => id),
    [secondId, firstId],
  );
  const hits = await owner(
    'GET',
    `/wiki/books/${bookId}/search?q=${encodeURIComponent('负责人')}`,
  );
  assert.equal(hits.items[0]?.pageId, firstId);
  const { today, ...schedule } = await owner('GET', schedulePath);
  assert.ok(schedule.dueOn);
  const reminder = await owner('GET', '/wiki/review-schedules/reminder');
  assert.equal(reminder.due, true);
  const excerpt = await owner(
    'GET',
    `/documents/${source.documentId}/source?${new URLSearchParams(source.reference)}`,
  );
  assert.ok(excerpt.excerpt.includes(sourceFact));
  await reader('GET', pagePath, undefined, 404);
  await reader('GET', `${pagePath}?view=draft`, undefined, 404);
  await reader('GET', `${pagePath}/versions`, undefined, 404);
  await outsider('GET', pagePath, undefined, 404);
  await outsider('GET', `/wiki/books/${bookId}`, undefined, 404);
  assert.equal((await outsider('GET', '/wiki/pages')).items.length, 0);
  return {
    published,
    draft,
    history,
    archived,
    book,
    hits,
    schedule,
    reminder,
    excerpt,
    ownership: await admin('GET', `${pagePath}/ownership`),
  };
}

async function verifyWikiGenerationChange(ctx, data) {
  const { admin, owner } = ctx.actors;
  const { bookId, firstId, pagePath, source } = data;
  await admin(
    'POST',
    `/documents/${source.documentId}/rebuild-indexes`,
    {},
    202,
  );
  await eventually(
    async () => {
      const heads = await active(
        ctx.env,
        source.documentId,
        source.reference.version,
      );
      return heads.some(
        ({ pipeline, generation }) =>
          pipeline === 'rag' && generation !== source.reference.generation,
      );
    },
    'Wiki reference invalidation after index rebuild',
    45000,
  );
  await owner('GET', pagePath, undefined, 404);
  await owner('GET', `${pagePath}/versions/2`, undefined, 404);
  await owner('GET', `/wiki/books/${bookId}`, undefined, 404);
  assert.deepEqual(await owner('GET', '/wiki/review-schedules/reminder'), {
    due: false,
  });
  const { items } = await admin('GET', '/wiki/source-reviews');
  const affected = items.filter(({ pageId }) => pageId === firstId);
  assert.deepEqual(
    affected.map(({ view, reasons }) => [view, reasons]).sort(),
    [
      ['draft', ['index_changed']],
      ['published', ['index_changed']],
    ],
  );
  return {
    readerBlocked: true,
    directoryHidden: true,
    sourceReview: 'index_changed',
  };
}

module.exports = {
  seedWiki,
  wikiDigests,
  readWiki,
  verifyWikiGenerationChange,
};
