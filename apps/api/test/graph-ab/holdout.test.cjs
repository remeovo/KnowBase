const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const manifest = require('../../../../benchmarks/graph-holdout-v1/corpus.json');
const {
  loadHoldout,
  readIndexedCoverage,
  readIndexedEvidence,
  summarizeHoldout,
  verifyWithheld,
  diagnoseMiss,
} = require('./holdout.cjs');

const root = path.resolve(__dirname, '../../../..');

test('probe-only diagnosis compares a wider window and an anchor from the question, never gold text', async () => {
  const item = {
    question: 'LiteLLM 到 Milvus 如何转发？',
    proof: [['runbook', 'the original evidence']],
  };
  const calls = [];
  const env = {
    probe: async (...args) => {
      calls.push(args);
      return { baseline: { items: [] } };
    },
  };
  assert.deepEqual(await diagnoseMiss(env, item, {}, 5, new Set()), {
    'wider-window': [false],
    'first-explicit-anchor': [false],
  });
  assert.deepEqual(calls, [
    ['acceptance-reader', item.question, 10],
    ['acceptance-reader', 'LiteLLM', 5],
  ]);
});

test('loads unmodified Git blobs and validates frozen visible and withheld evidence', async () => {
  const fixture = await loadHoldout(manifest, root);
  assert.equal(Object.keys(fixture.documents).length, 5);
  assert.equal(fixture.markdown, true);
  assert.equal(fixture.cases.length, 8);
});

test('rejects changed source bytes and invalid visible proof annotations', async () => {
  await assert.rejects(
    loadHoldout(manifest, root, async () => Buffer.from('changed')),
    /m1-acceptance-report/u,
  );
  const fixture = structuredClone(manifest);
  fixture.cases[0].proof[0] = fixture.cases.at(-1).withheldProof[0];
  await assert.rejects(loadHoldout(fixture, root), /shadow-to-managed/u);
});

test('the index diagnostic reads active generations and distinguishes indexed from missing text', async () => {
  const cases = [
    {
      id: 'fact',
      proof: [
        ['first', 'fact here'],
        ['first', 'absent'],
      ],
    },
  ];
  const env = {
    source: {
      query: async (_sql, keys) => {
        assert.deepEqual(keys, [['document']]);
        return [{ generation: 'active' }];
      },
    },
    elastic: {
      search: async (request) => {
        assert.deepEqual(request.query.terms.generation_id, ['active']);
        return {
          hits: {
            total: { value: 1 },
            hits: [
              { _source: { document_id: 'document', content: 'A fact here.' } },
            ],
          },
        };
      },
    },
  };
  assert.deepEqual(
    await readIndexedCoverage(env, { document: 'first' }, cases),
    { fact: [true, false] },
  );
});

test('scans past the first page without accepting changing totals or a stalled cursor', async () => {
  const cases = [{ id: 'later', proof: [['first', 'target sentence']] }];
  const titles = { document: 'first' };
  const first = Array.from({ length: 1000 }, (_, index) => ({
    _source: { document_id: 'document', content: 'other' },
    sort: ['active', index],
  }));
  const following = {
    _source: { document_id: 'document', content: 'target sentence' },
    sort: ['active', 1000],
  };
  const response = (docs, value) => ({
    hits: { total: { value }, hits: docs },
  });
  const run = (second, firstTotal = 1001) =>
    readIndexedEvidence(
      {
        source: { query: async () => [{ generation: 'active' }] },
        elastic: {
          search: async (request) => {
            if (!request.search_after) return response(first, firstTotal);
            assert.deepEqual(request.search_after, first.at(-1).sort);
            return second;
          },
        },
      },
      titles,
      cases,
    );
  assert.deepEqual(await run(response([following], 1001)), {
    coverage: { later: [true] },
    chunks: 1001,
  });
  await assert.rejects(
    run(response([following], 1002)),
    /changed during coverage scan/u,
  );
  await assert.rejects(
    run(response([first.at(-1)], 1002), 1002),
    /did not advance/u,
  );
});

test('the access control requires an authorized hit and explicit denial at the source endpoint', async () => {
  const item = {
    id: 'acl',
    withheldProof: [['restricted', 'the withheld fact']],
  };
  const source = {
    documentId: 'doc',
    documentVersion: 1,
    chunkIndex: 0,
    content: 'the withheld fact',
    sourceReference: {
      generation: 'active',
      contentId: 'content',
      version: 1,
      chunkIndex: 0,
    },
  };
  const calls = [];
  const reader = async (...args) => calls.push(args);
  const owner = async () => ({ excerpt: source.content });
  await assert.rejects(
    verifyWithheld(
      item,
      { baseline: { items: [] } },
      { doc: 'restricted' },
      reader,
      owner,
    ),
    /authorized retrieval control/u,
  );
  const result = await verifyWithheld(
    item,
    { baseline: { items: [source] } },
    { doc: 'restricted' },
    reader,
    owner,
  );
  assert.deepEqual(result, { authorizedCoverage: 1, forbiddenSources: 1 });
  assert.deepEqual(calls, [
    [
      'GET',
      '/documents/doc/source?generation=active&contentId=content&version=1&chunkIndex=0',
      undefined,
      403,
    ],
  ]);
});

test('the evidence gate requires a complete relation gain, no lost quotes and a successful permission control', () => {
  const row = (group, baselineCoverage, candidateCoverage, rest) => ({
    id: group,
    group,
    baselineCoverage,
    candidateCoverage,
    ...rest,
  });
  const access = row('access', [], [], { access: { forbiddenSources: 1 } });
  const gain = row('identity', [true, false], [true, true]);
  const ordinary = row('ordinary', [true], [true]);
  assert.equal(
    summarizeHoldout([gain, ordinary, access]).passesEvidenceGate,
    true,
  );
  assert.equal(summarizeHoldout([gain, ordinary]).passesEvidenceGate, false);
  assert.equal(
    summarizeHoldout([gain, ordinary, { ...access, access: undefined }])
      .passesEvidenceGate,
    false,
  );
  assert.equal(
    summarizeHoldout([
      gain,
      ordinary,
      access,
      row('negative', [], [], { proved: 1 }),
    ]).passesEvidenceGate,
    false,
  );
  assert.equal(
    summarizeHoldout([
      gain,
      { ...ordinary, candidateCoverage: [false] },
      access,
    ]).passesEvidenceGate,
    false,
  );
  assert.equal(
    summarizeHoldout([
      { ...gain, candidateCoverage: [true, false] },
      ordinary,
      access,
    ]).passesEvidenceGate,
    false,
  );
});
