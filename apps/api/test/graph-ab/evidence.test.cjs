const assert = require('node:assert/strict');
const { test } = require('node:test');
const { covered, originalEvidence } = require('./evidence.cjs');

const path = {
  entities: [
    { name: '发送端', type: '系统' },
    { name: '中转端', type: '系统' },
    { name: '归档端', type: '系统' },
  ],
  relations: [
    { chunkId: 'first-graph', type: '发送' },
    { chunkId: 'second-graph', type: '归档' },
  ],
};
const admitted = {
  chunkId: 'first-graph',
  content:
    '实体路径：发送端（系统） -> 中转端（系统） -> 归档端（系统）\n关系：发送、归档',
  sources: ['graph'],
};

test('reads all path edges and preserves already admitted originals', async () => {
  const first = { chunkId: 'first-original', sources: ['semantic'] };
  const reads = [];
  const result = await originalEvidence(
    [path, path],
    [first, admitted],
    async (edge) => {
      reads.push(edge.chunkId);
      return { chunkId: edge.chunkId.replace('-graph', '-original') };
    },
  );
  assert.deepEqual(reads, ['first-graph', 'second-graph']);
  assert.deepEqual(result, [{ chunkId: 'second-original' }]);
});

test('one unavailable edge excludes the whole path', async () => {
  assert.deepEqual(
    await originalEvidence([path], [admitted], (edge) =>
      edge.chunkId === 'first-graph' ? { chunkId: 'first-original' } : null,
    ),
    [],
  );
});

test('never reads a path that production did not admit', async () => {
  assert.deepEqual(
    await originalEvidence([path], [], () => assert.fail('unexpected read')),
    [],
  );
});

test('an original-source read failure does not supplement a partial path', async () => {
  assert.deepEqual(
    await originalEvidence([path], [admitted], async (edge) => {
      if (edge.chunkId === 'second-graph') throw Error('unavailable');
      return { chunkId: 'first-original' };
    }),
    [],
  );
});

test('requires a locatable document source for exact evidence coverage', () => {
  const proof = [['original', '同一  事实。']];
  const item = {
    documentId: 'doc',
    documentVersion: 1,
    chunkIndex: 0,
    content: '标题\n同一 事实。',
  };
  const sourceReference = {
    generation: 'rag-generation',
    contentId: 'content',
    version: 1,
    chunkIndex: 0,
  };
  const titles = { doc: 'original' };
  assert.deepEqual(covered(proof, [item], titles), [false]);
  assert.deepEqual(covered(proof, [{ ...item, sourceReference }], titles), [
    true,
  ]);
  assert.deepEqual(
    covered(
      proof,
      [{ ...item, sourceReference: { ...sourceReference, version: 2 } }],
      titles,
    ),
    [false],
  );
});
