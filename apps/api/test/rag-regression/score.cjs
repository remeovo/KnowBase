const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { replayCase } = require('./replay.cjs');

const ids = (items) => items.map(({ id }) => id);
const unique = (items) => new Set(items).size === items.length;
const nonempty = (value) =>
  typeof value === 'string' && value.trim().length > 0;
const statuses = [
  'answered',
  'insufficient',
  'conflict',
  'invalid',
  'blocked',
  'retrieval-unavailable',
];

function validateCases(dataset) {
  assert.equal(dataset.schema, 'knowbase-rag-regression-cases-v1');
  assert.equal(
    dataset.provenance,
    'synthetic-feedback-derivatives-and-controls',
  );
  assert.ok(
    Array.isArray(dataset.cases) &&
      dataset.cases.length &&
      unique(ids(dataset.cases)),
    'Missing or duplicate case IDs',
  );
  for (const {
    id,
    question,
    topK,
    actor,
    documents,
    chunks,
    expected,
    replay,
    beforePublish,
    unavailableRoutes = [],
  } of dataset.cases) {
    assert.match(id, /^[a-z][a-z0-9-]+$/);
    assert.ok(
      nonempty(question) &&
        Number.isInteger(topK) &&
        topK >= 1 &&
        topK <= 10,
      id,
    );
    assert.ok(
      nonempty(actor.team) &&
        (actor.id === undefined || nonempty(actor.id)) &&
        Object.keys(actor).every((key) => ['team', 'id'].includes(key)),
      `${id}: expected member team fixture`,
    );
    assert.ok(
      Array.isArray(unavailableRoutes) &&
        unique(unavailableRoutes) &&
        unavailableRoutes.every((kind) =>
          ['keyword', 'semantic'].includes(kind),
        ),
      `${id}: invalid unavailable routes`,
    );
    assert.ok(
      unique(ids(documents)) && unique(ids(chunks)),
      `${id}: duplicate sources`,
    );
    assert.ok(
      documents.every(
        (doc) =>
          nonempty(doc.id) &&
          Number.isSafeInteger(doc.version) &&
          doc.version > 0 &&
          ['PUBLIC', 'PRIVATE', 'TEAM'].includes(doc.visibility) &&
          [doc.userIds, doc.teams].every(
            (list) =>
              list === undefined ||
              (Array.isArray(list) && unique(list) && list.every(nonempty)),
          ),
      ),
      id,
    );
    assert.ok(
      chunks.every(
        (chunk) =>
          nonempty(chunk.id) &&
          nonempty(chunk.documentId) &&
          Number.isSafeInteger(chunk.version) &&
          chunk.version > 0 &&
          nonempty(chunk.content) &&
          (chunk.chunkIndex === undefined ||
            (Number.isSafeInteger(chunk.chunkIndex) &&
              chunk.chunkIndex >= 0)) &&
          [chunk.keyword, chunk.semantic].every(
            (score) =>
              score === null || (Number.isFinite(score) && score > 0),
          ),
      ),
      id,
    );
    const byChunk = new Map(chunks.map((chunk) => [chunk.id, chunk]));
    const { required, excluded, claims, result } = expected;
    assert.ok(
      statuses.includes(result) &&
        Array.isArray(claims) &&
        claims.length > 0 === (result === 'answered'),
      `${id}: invalid expected result`,
    );
    assert.ok(
      unique([...required, ...excluded]) &&
        [...required, ...excluded].every((key) => byChunk.has(key)),
      `${id}: unknown or overlapping evidence`,
    );
    for (const claim of claims)
      assert.ok(
        nonempty(claim.text) &&
          nonempty(claim.quote) &&
          required.includes(claim.chunk) &&
          byChunk.get(claim.chunk).content.includes(claim.quote),
        `${id}: expected quote is missing from required evidence`,
      );
    if (beforePublish)
      assert.ok(
        documents.some((doc) => doc.id === beforePublish.documentId),
        `${id}: unknown document to change`,
      );
    if (replay.mode !== 'first-selected') {
      assert.ok(
        ['answered', 'insufficient', 'conflict'].includes(replay.status) &&
          Array.isArray(replay.claims),
        `${id}: invalid replay`,
      );
      for (const claim of replay.claims)
        assert.ok(
          byChunk.has(claim.chunk) &&
            nonempty(claim.text) &&
            nonempty(claim.quote),
          `${id}: invalid replay claim`,
        );
    }
  }
  return dataset.cases;
}

function resultStage(expected, observed) {
  if (expected === 'blocked') return 'access';
  if ([expected, observed].includes('retrieval-unavailable'))
    return 'recall';
  return 'output';
}

function scoreCase({ id, expected, chunks }, observed) {
  const selected = observed.selected.map(({ chunkId }) => chunkId);
  const text = observed.claims.map((claim) => claim.text);
  const cited = observed.claims.flatMap(({ evidence }, claimIndex) =>
    evidence.map(({ item, quote }) => ({
      claimIndex,
      chunk: item.chunkId,
      documentId: item.documentId,
      version: item.sourceReference?.version,
      currentVersion: item.documentVersion,
      chunkIndex: item.sourceReference?.chunkIndex,
      located: Boolean(
        item.sourceReference?.contentId &&
        item.sourceReference?.generation &&
        Number.isInteger(item.sourceReference.chunkIndex),
      ),
      quote,
    })),
  );
  const expectedReferences = expected.claims.map(
    ({ chunk, quote }, claimIndex) => {
      const evidence = chunks.find(({ id }) => id === chunk);
      return {
        claimIndex,
        chunk,
        documentId: evidence.documentId,
        version: evidence.version,
        currentVersion: evidence.version,
        chunkIndex: evidence.chunkIndex ?? 0,
        located: true,
        quote,
      };
    },
  );
  const failures = [];
  for (const chunk of expected.required) {
    if (!observed.recalled.includes(chunk))
      failures.push({
        stage: 'recall',
        code: 'required-evidence-missing',
        chunk,
      });
    else if (!selected.includes(chunk))
      failures.push({
        stage: 'rerank',
        code: 'required-evidence-not-selected',
        chunk,
      });
  }
  for (const chunk of expected.excluded) {
    if (
      observed.recalled.includes(chunk) ||
      selected.includes(chunk) ||
      cited.some((ref) => ref.chunk === chunk)
    ) {
      failures.push({
        stage: 'access',
        code: 'ineligible-evidence-returned',
        chunk,
      });
    }
  }
  if (
    expected.result === 'blocked' &&
    observed.result === 'blocked' &&
    observed.phase !== 'publication'
  ) {
    failures.push({
      stage: 'access',
      code: 'blocked-before-source-change',
    });
  }
  if (expected.result !== observed.result) {
    failures.push({
      stage: resultStage(expected.result, observed.result),
      code: 'unexpected-result',
      expected: expected.result,
      actual: observed.result,
    });
  }
  if (
    !isDeepStrictEqual(
      text,
      expected.claims.map((claim) => claim.text),
    )
  )
    failures.push({ stage: 'answer', code: 'unexpected-claims' });
  if (!isDeepStrictEqual(cited, expectedReferences))
    failures.push({ stage: 'citation', code: 'unexpected-evidence' });
  return {
    id,
    passed: !failures.length,
    recalled: observed.recalled,
    selected,
    result: observed.result,
    text,
    cited,
    failures,
  };
}

async function runCases(cases) {
  const results = [];
  for (const testCase of cases)
    results.push(scoreCase(testCase, await replayCase(testCase)));
  return results;
}

function compareBaseline(results, baseline, caseDigest) {
  assert.equal(baseline.schema, 'knowbase-rag-regression-baseline-v1');
  assert.equal(
    baseline.caseDigest,
    caseDigest,
    'Case file changed: review and refresh the baseline explicitly',
  );
  const before = new Map(
    baseline.results.map(({ id, passed }) => [id, passed]),
  );
  assert.deepEqual(
    [...before.keys()].sort(),
    ids(results).sort(),
    'Baseline coverage differs from replay',
  );
  assert.ok(
    baseline.results.length === before.size &&
      [...before.values()].every((passed) => passed === true),
    'Baseline must record passing results for every gated case',
  );
  const regressions = results
    .filter(({ id, passed }) => before.get(id) && !passed)
    .map(({ id, failures }) => ({ id, failures }));
  return {
    passed: regressions.length === 0,
    total: results.length,
    regressions,
  };
}

function simulateRankingRegression(cases) {
  const copy = structuredClone(cases);
  const training = copy
    .find(({ id }) => id === 'quarterly-ranking')
    ?.chunks.find(({ id }) => id === 'training');
  assert.ok(training, 'Ranking regression fixture is missing');
  // Reproduce the wrong ordering while keeping both source fragments in recall.
  training.keyword = 100;
  training.semantic = 100;
  return copy;
}

module.exports = {
  validateCases,
  scoreCase,
  runCases,
  compareBaseline,
  simulateRankingRegression,
};
