const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const {
  readPublicManifest,
  readFullPublicManifest,
  loadPublicWorkflows,
  summarizeScreen,
} = require('./public-workflow-screen.cjs');

const frozen = (version) =>
  readFileSync(
    path.resolve(
      __dirname,
      `../../../../benchmarks/graph-public-workflows-v${version}/corpus.json`,
    ),
  );

test('expands the public freeze without replacing any v1 source, question or settings', () => {
  const [base, extra] = [1, 2].map(frozen);
  const prior = readPublicManifest(base);
  const extended = readPublicManifest(base, extra);
  assert.equal(extended.topK, prior.topK);
  assert.equal(extended.sourceCommit, prior.sourceCommit);
  assert.deepEqual(extended.restricted, prior.restricted);
  assert.deepEqual(extended.cases.slice(0, prior.cases.length), prior.cases);
  for (const [title, source] of Object.entries(prior.documents))
    assert.deepEqual(extended.documents[title], source);
  const encode = (transform) => {
    const manifest = JSON.parse(extra);
    transform(manifest);
    return JSON.stringify(manifest);
  };
  assert.throws(
    () => readPublicManifest(`${base}\n`, extra),
    /v1 freeze changed/u,
  );
  assert.throws(
    () =>
      readPublicManifest(
        base,
        encode((manifest) => {
          manifest.documents.job = prior.documents.job;
        }),
      ),
    /Duplicate source: job/u,
  );
  assert.throws(
    () =>
      readPublicManifest(
        base,
        encode((manifest) => {
          manifest.cases.push(prior.cases[0]);
        }),
      ),
    /Duplicate case: scheduled-pod-retry/u,
  );
  assert.throws(() =>
    readPublicManifest(
      base,
      encode((manifest) => {
        manifest.topK = 1;
      }),
    ),
  );
});

test('uses each full upstream file once without editing frozen questions or evidence', () => {
  const [base, extra, full] = [1, 2, 3].map(frozen);
  const fixture = readFullPublicManifest(base, extra, full);
  const prior = readPublicManifest(base, extra);
  assert.equal(fixture.topK, prior.topK);
  assert.deepEqual(fixture.restricted, prior.restricted);
  assert.equal(
    Object.keys(fixture.documents).length,
    Object.keys(prior.documents).length - 1,
  );
  for (const [title, original] of Object.entries(prior.documents)) {
    const source =
      fixture.documents[title === 'selectorless-service' ? 'service' : title];
    assert.deepEqual(source, { path: original.path, sha256: original.sha256 });
  }
  assert.equal(fixture.cases.length, prior.cases.length);
  for (const [index, item] of fixture.cases.entries()) {
    const previous = prior.cases[index];
    assert.deepEqual(item, {
      ...previous,
      proof: previous.proof.map(([title, quote]) => [
        title === 'selectorless-service' ? 'service' : title,
        quote,
      ]),
    });
  }
  assert.throws(
    () => readFullPublicManifest(base, `${extra}\n`, full),
    /v2 freeze changed/u,
  );
  for (const [sourceAliases, reason] of [
    [{}, /Full source uploaded twice/u],
    [{ 'selectorless-service': 'statefulset' }, /Invalid full-source alias/u],
    [
      { 'selectorless-service': 'service', service: 'selectorless-service' },
      /Invalid full-source alias/u,
    ],
  ])
    assert.throws(
      () =>
        readFullPublicManifest(
          base,
          extra,
          JSON.stringify({ ...JSON.parse(full), sourceAliases }),
        ),
      reason,
    );
});

test('validates pinned source bytes, exact excerpts and cross-document proof', async () => {
  const sourceCommit = 'a'.repeat(40);
  const texts = {
    first: 'first hop\nexcluded',
    second: 'other hop\ncontrol',
    private: 'private line',
  };
  const fixture = {
    schema: 'graph-public-workflows-v1',
    sourceCommit,
    topK: 5,
    documents: Object.fromEntries(
      Object.entries(texts).map(([title, text]) => [
        title,
        {
          path: `docs/${title}.md`,
          lines: [1, title === 'second' ? 2 : 1],
          sha256: createHash('sha256').update(text).digest('hex'),
        },
      ]),
    ),
    restricted: ['private'],
    cases: [
      {
        id: 'cross',
        group: 'identity',
        question: 'Cross?',
        proof: [
          ['first', 'first hop'],
          ['second', 'other hop'],
        ],
      },
      {
        id: 'time',
        group: 'temporal',
        question: 'When?',
        proof: [
          ['first', 'first hop'],
          ['second', 'other hop'],
        ],
      },
      {
        id: 'normal',
        group: 'ordinary',
        question: 'What?',
        proof: [['second', 'control']],
      },
      {
        id: 'negative',
        group: 'negative',
        question: 'Not?',
        proof: [['second', 'control']],
      },
      {
        id: 'access',
        group: 'access',
        question: 'Who?',
        proof: [],
        withheldProof: [['private', 'private line']],
      },
    ],
  };
  const read = async (revision, file) => {
    assert.equal(revision, sourceCommit);
    return Buffer.from(texts[file.slice(5, -3)]);
  };
  assert.equal(
    (await loadPublicWorkflows(fixture, read)).documents.first,
    'first hop',
  );
  await assert.rejects(
    loadPublicWorkflows(fixture, async () => Buffer.from('changed')),
    /docs\/first\.md/u,
  );
  fixture.cases[0].proof[1] = ['first', 'excluded'];
  await assert.rejects(loadPublicWorkflows(fixture, read), /cross/u);
  fixture.cases[0].proof[1] = ['first', 'first hop'];
  await assert.rejects(
    loadPublicWorkflows(fixture, read),
    /must cross source documents/u,
  );
});

test('separates repeated baseline misses from index misses, coverage changes and text wins', () => {
  const cases = [
    'resolved',
    'gap',
    'complete',
    'index-miss',
    'changing',
    'text-changing',
    'text-loss',
  ].map((id) => ({ id, group: 'identity', proof: [0, 1] }));
  const row = (
    id,
    baselineCoverage,
    candidateCoverage,
    indexedCoverage = [true, true],
  ) => ({ id, indexedCoverage, baselineCoverage, candidateCoverage });
  const first = [
    row('resolved', [true, false], [true, true]),
    row('gap', [true, false], [true, false]),
    row('complete', [true, true], [true, true]),
    row('index-miss', [true, false], [true, false], [true, false]),
    row('changing', [true, false], [true, true]),
    row('text-changing', [true, false], [true, false]),
    row('text-loss', [true, true], [true, false]),
  ];
  const second = structuredClone(first);
  second[4].baselineCoverage[1] = true;
  second[5].candidateCoverage[1] = true;
  assert.deepEqual(summarizeScreen(cases, first, second), {
    multihopCases: 7,
    baselineCompleteBoth: ['complete', 'text-loss'],
    stableMultihopGaps: ['resolved', 'gap', 'text-changing'],
    textRecoveredBoth: ['resolved'],
    unresolvedBoth: ['gap'],
    unstableBaseline: ['changing'],
    unstableTextControl: ['text-changing'],
    unindexed: ['index-miss'],
    textRegressions: ['text-loss'],
    accessVerified: [],
  });
});

test('rejects incomplete passes, malformed coverage and unverified access controls', () => {
  const cases = [{ id: 'access', group: 'access', proof: [] }];
  const row = {
    id: 'access',
    indexedCoverage: [],
    baselineCoverage: [],
    candidateCoverage: [],
  };
  const verified = { ...row, access: { forbiddenSources: 1 } };
  assert.throws(() => summarizeScreen(cases, [verified], []));
  assert.throws(
    () =>
      summarizeScreen(
        cases,
        [verified],
        [{ ...verified, candidateCoverage: [true] }],
      ),
    /invalid candidateCoverage/u,
  );
  assert.throws(() => summarizeScreen(cases, [row], [verified]), /access/u);
  assert.deepEqual(
    summarizeScreen(cases, [verified], [verified]).accessVerified,
    ['access'],
  );
});

test('does not treat a control read failure as confirmed unresolved evidence', () => {
  const cases = [{ id: 'gap', group: 'identity', proof: [0, 1] }];
  const row = {
    id: 'gap',
    indexedCoverage: [true, true],
    baselineCoverage: [true, false],
    candidateCoverage: [true, false],
  };
  const result = summarizeScreen(
    cases,
    [row],
    [{ ...row, control: { failed: true } }],
  );
  assert.deepEqual(result.stableMultihopGaps, ['gap']);
  assert.deepEqual(result.textFailures, ['gap']);
  assert.deepEqual(result.unresolvedBoth, []);
});
