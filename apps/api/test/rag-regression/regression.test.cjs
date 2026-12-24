const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { validateCases, scoreCase, runCases } = require('./score.cjs');
const fixtures = require('../../../../benchmarks/knowbase-rag-regression-v1/cases.json');
const cli = path.join(__dirname, 'run.cjs');

const run = (...args) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

test('replays the frozen baseline offline and archives an isolated regression with its actual cause', async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), 'knowbase-rag-regression-'),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const passing = path.join(root, 'passing');
  const failing = path.join(root, 'failing');
  const baseline = run('--output', passing);
  assert.equal(baseline.status, 0, baseline.stderr);
  const count = fixtures.cases.length;
  assert.ok(
    baseline.stdout
      .split('\n')
      .some((line) => line.startsWith(`${count}/${count} cases passed`)),
  );
  const report = await readFile(path.join(passing, 'report.json'), 'utf8');
  assert.equal(JSON.parse(report).passed, true);
  const mutation = run(
    '--simulate-ranking-regression',
    '--output',
    failing,
  );
  assert.equal(mutation.status, 1, mutation.stderr);
  assert.match(
    mutation.stderr,
    /quarterly-ranking: rerank\/required-evidence-not-selected/,
  );
  const compared = JSON.parse(
    await readFile(path.join(failing, 'report.json'), 'utf8'),
  );
  assert.deepEqual(
    compared.regressions.map(({ id }) => id),
    ['quarterly-ranking'],
  );
  const failingCase = compared.results.find(
    ({ id }) => id === 'quarterly-ranking',
  );
  assert.ok(failingCase.recalled.includes('self-check'));
  assert.deepEqual(failingCase.selected, ['training']);
  assert.match(failingCase.text[0], /20 个工作日/);
  assert.equal(run('--output', passing).status, 2);
  assert.equal(
    await readFile(path.join(passing, 'report.json'), 'utf8'),
    report,
  );
});

test('a valid-looking answer still fails if it cites the wrong revision', () => {
  const fixture = fixtures.cases.find(({ id }) => id === 'travel-revised');
  const [claim] = fixture.expected.claims;
  const item = {
    chunkId: claim.chunk,
    documentId: 'travel',
    documentVersion: 2,
    sourceReference: {
      version: 1,
      contentId: 'content',
      generation: 'generation',
      chunkIndex: 0,
    },
  };
  const result = scoreCase(fixture, {
    recalled: [claim.chunk],
    selected: [item],
    result: 'answered',
    claims: [
      { text: claim.text, evidence: [{ item, quote: claim.quote }] },
    ],
  });
  assert.deepEqual(
    result.failures.map(({ stage }) => stage),
    ['citation'],
  );
});

test('excluded evidence fails even when the final response refuses to answer', () => {
  const fixture = fixtures.cases.find(({ id }) => id === 'team-excluded');
  const result = scoreCase(fixture, {
    recalled: ['finance'],
    selected: [],
    result: 'insufficient',
    claims: [],
  });
  assert.deepEqual(result.failures, [
    {
      stage: 'access',
      code: 'ineligible-evidence-returned',
      chunk: 'finance',
    },
  ]);
});

test('rejects duplicate IDs and unverifiable assertions before running replay', () => {
  const duplicate = structuredClone(fixtures);
  duplicate.cases.push(duplicate.cases[0]);
  assert.throws(() => validateCases(duplicate), /duplicate case IDs/);
  const changed = structuredClone(fixtures);
  changed.cases[0].expected.claims[0].quote = 'missing from source';
  assert.throws(() => validateCases(changed), /expected quote is missing/);
});

test('detects losing one required source even when the other recall route still returns evidence', async () => {
  const fixture = structuredClone(
    fixtures.cases.find(({ id }) => id === 'filing-two-routes'),
  );
  const owner = fixture.chunks.find(({ id }) => id === 'filing-owner');
  owner.semantic = null;
  const [result] = await runCases([fixture]);
  assert.equal(result.passed, false);
  assert.deepEqual(result.selected, ['filing-deadline']);
  assert.deepEqual(
    result.failures.filter(({ stage }) => stage === 'recall'),
    [
      {
        stage: 'recall',
        code: 'required-evidence-missing',
        chunk: 'filing-owner',
      },
    ],
  );
});

test('applies different team permissions to the same question and indexed sources', async () => {
  const allowed = fixtures.cases.find(
    ({ id }) => id === 'warehouse-team-can-answer',
  );
  const denied = fixtures.cases.find(
    ({ id }) => id === 'warehouse-outsider-cannot-answer',
  );
  assert.equal(allowed.question, denied.question);
  assert.deepEqual(allowed.documents, denied.documents);
  assert.deepEqual(allowed.chunks, denied.chunks);
  const [member, outsider] = await runCases([allowed, denied]);
  assert.equal(member.passed, true);
  assert.equal(outsider.passed, true);
  assert.deepEqual(
    member.cited.map(({ chunk }) => chunk),
    ['warehouse-desk'],
  );
  assert.deepEqual(outsider.recalled, ['warehouse-office']);
  assert.equal(outsider.result, 'insufficient');
});

test('reports an unavailable index separately from healthy empty recall', async () => {
  const scenarios = new Map([
    ['keyword-outage-fallback', 'answered'],
    ['semantic-outage-fallback', 'answered'],
    ['both-recall-routes-unavailable', 'retrieval-unavailable'],
    ['outage-no-usable-hit', 'retrieval-unavailable'],
    ['outage-remaining-hit-forbidden', 'retrieval-unavailable'],
    ['healthy-empty-recall', 'insufficient'],
  ]);
  const cases = fixtures.cases.filter(({ id }) => scenarios.has(id));
  const results = await runCases(cases);
  assert.equal(results.length, scenarios.size);
  for (const result of results) {
    assert.equal(result.result, scenarios.get(result.id), result.id);
    assert.equal(result.passed, true, JSON.stringify(result.failures));
  }

  const healthy = cases.find(({ id }) => id === 'healthy-empty-recall');
  const [outage] = await runCases([
    { ...healthy, unavailableRoutes: ['keyword'] },
  ]);
  assert.deepEqual(outage.failures, [
    {
      stage: 'recall',
      code: 'unexpected-result',
      expected: 'insufficient',
      actual: 'retrieval-unavailable',
    },
  ]);
});

test('detects a team document returned when its explicit allowlist excludes the reader’s team', async () => {
  const fixture = structuredClone(
    fixtures.cases.find(
      ({ id }) => id === 'team-allowlist-denies-same-team-reader',
    ),
  );
  const [denied] = await runCases([fixture]);
  assert.equal(denied.passed, true);
  const document = fixture.documents.find(
    ({ id }) => id === 'incident-confidential',
  );
  assert.equal(document.team, fixture.actor.team);
  document.teams = [];
  const [leaked] = await runCases([fixture]);
  assert.deepEqual(leaked.failures, [
    {
      stage: 'access',
      code: 'ineligible-evidence-returned',
      chunk: 'incident-confidential',
    },
  ]);
});

test('rejects a citation at the wrong index even when its document, revision and quote match', () => {
  const fixture = fixtures.cases.find(
    ({ id }) => id === 'same-document-distinct-chunk-index',
  );
  const [claim] = fixture.expected.claims;
  const source = fixture.chunks.find(({ id }) => id === claim.chunk);
  const item = {
    chunkId: source.id,
    documentId: source.documentId,
    documentVersion: source.version,
    sourceReference: {
      version: source.version,
      contentId: 'content',
      generation: 'generation',
      chunkIndex: 3,
    },
  };
  const observation = {
    recalled: [claim.chunk],
    selected: [item],
    result: 'answered',
    claims: [
      { text: claim.text, evidence: [{ item, quote: claim.quote }] },
    ],
  };
  assert.deepEqual(scoreCase(fixture, observation).failures, [
    { stage: 'citation', code: 'unexpected-evidence' },
  ]);
  item.sourceReference.chunkIndex = source.chunkIndex;
  assert.equal(scoreCase(fixture, observation).passed, true);
});
