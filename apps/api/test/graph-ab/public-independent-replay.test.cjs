const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scoreCase } = require('./public-independent-replay.cjs');

const source = (title, content, chunkIndex) => ({
  title,
  content,
  chunkId: `${title}:${chunkIndex}`,
  documentId: title,
  documentVersion: 1,
  chunkIndex,
  sourceReference: {
    contentId: title,
    version: 1,
    generation: title,
    chunkIndex,
  },
});

function setup() {
  const original = source(
    'start',
    '[Target](/docs/target/) [Private](/docs/private/)',
    0,
  );
  const tail = source('start', 'No proof.', 1);
  const target = source('target', 'Target proof.', 1);
  const parameters = {
    env: {
      probe: async () => ({
        baseline: { items: [original, tail] },
        paths: [],
        baselineMs: 1,
      }),
    },
    item: {
      id: 'case',
      group: 'identity',
      question: 'route',
      proof: [['target', 'Target proof.']],
    },
    fixture: { topK: 5 },
    titles: { start: 'start', target: 'target', private: 'private' },
    forbidden: new Set(['private']),
    controls: {
      facts: [],
      pages: [{ url: '/docs/target/', title: 'target', chunks: [target] }],
      routeEndpoints: () => ['start', 'end'],
      markdownBlocks: (text) => [{ kind: 'paragraph', text }],
      fits: () => true,
    },
  };
  return { parameters, target };
}

test('uses the same live window and requires HTTP proof and cross-team denial for added evidence', async () => {
  const { parameters, target } = setup();
  const calls = [];
  const actors = {
    reader: async (method, route) => {
      calls.push([method, route, 200]);
      return { excerpt: target.content };
    },
    outsider: async (method, route, _body, status) =>
      calls.push([method, route, status]),
  };
  const row = await scoreCase({ ...parameters, actors });
  assert.deepEqual(row.baselineCoverage, [false]);
  assert.deepEqual(row.graphCoverage, [false]);
  assert.deepEqual(row.linkCoverage, [true]);
  assert.deepEqual(row.linkAdded, ['target:1']);
  assert.deepEqual(calls, [
    [
      'GET',
      '/documents/target/source?contentId=target&version=1&generation=target&chunkIndex=1',
      200,
    ],
    [
      'GET',
      '/documents/target/source?contentId=target&version=1&generation=target&chunkIndex=1',
      403,
    ],
  ]);
  await assert.rejects(
    scoreCase({
      ...parameters,
      actors: { ...actors, reader: async () => ({ excerpt: 'changed' }) },
    }),
  );
});

test('fails closed if a legacy graph path carries a forbidden document', async () => {
  const { parameters } = setup();
  parameters.env.probe = async () => ({
    baseline: { items: [] },
    paths: [{ relations: [{ documentId: 'private' }] }],
  });
  await assert.rejects(scoreCase(parameters), /case/u);
});
