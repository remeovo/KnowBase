const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  collectWidePass,
  summarizeWideWindow,
} = require('./public-workflow-wide.cjs');

test('uses the original question and larger window and rejects forbidden legacy edges', async () => {
  const fixture = {
    topK: 5,
    restricted: ['private'],
    cases: [
      {
        id: 'topic',
        question: 'Original question?',
        proof: [['public', 'original evidence']],
      },
    ],
  };
  const source = {
    documentId: 'allowed',
    documentVersion: 1,
    chunkIndex: 0,
    content: 'original evidence',
    sourceReference: {
      generation: 'active',
      version: 1,
      contentId: 'body',
      chunkIndex: 0,
    },
  };
  let paths = [];
  const env = {
    probe: async (...args) => {
      assert.deepEqual(args, ['acceptance-reader', 'Original question?', 10]);
      return { baseline: { items: [source] }, paths };
    },
  };
  const rows = [];
  const titles = { allowed: 'public', forbidden: 'private' };
  let saves = 0;
  const save = async () => {
    saves++;
  };
  await collectWidePass(env, fixture, titles, {}, rows, save);
  assert.deepEqual(rows, [{ id: 'topic', coverage: [true] }]);
  assert.equal(saves, 1);
  paths = [{ relations: [{ documentId: 'forbidden' }] }];
  await assert.rejects(
    collectWidePass(env, fixture, titles, {}, [], save),
    /topic/u,
  );
  assert.equal(saves, 1);
});

test('counts two-pass recoveries separately from unresolved, unstable and regressed proof', () => {
  const ids = ['restored', 'unresolved', 'unstable', 'regression', 'access'];
  const cases = ids.map((id) =>
    id === 'access'
      ? { id, proof: [], withheldProof: [{}] }
      : { id, proof: [{}, {}] },
  );
  const select = (column, values) =>
    ids.map((id, index) => ({
      id,
      [column]: values[index] ?? [],
      ...(id === 'access' && { access: { forbiddenSources: 1 } }),
    }));
  const a = select('baselineCoverage', [
    [true, false],
    [true, false],
    [true, false],
    [true, true],
  ]);
  const first = select('coverage', [
    [true, true],
    [true, false],
    [true, false],
    [false, true],
  ]);
  const second = select('coverage', [
    [true, true],
    [true, false],
    [true, true],
    [false, true],
  ]);
  const stableGaps = ids.slice(0, 3);
  assert.deepEqual(
    summarizeWideWindow(cases, [a, a], [first, second], stableGaps),
    {
      restoredBoth: ['restored'],
      unresolvedBoth: ['unresolved'],
      unstable: ['unstable'],
      regressions: ['regression'],
      accessVerified: ['access'],
    },
  );
  assert.throws(() =>
    summarizeWideWindow(cases, [a, a], [first, second.slice(1)], stableGaps),
  );
  second.at(-1).access.forbiddenSources = 0;
  assert.throws(
    () => summarizeWideWindow(cases, [a, a], [first, second], stableGaps),
    /access/u,
  );
});
