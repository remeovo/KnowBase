const assert = require('node:assert/strict');
const { test } = require('node:test');
const { resolveTravelStandard } = require('./prototype.cjs');
const { load } = require('../ingestion/runtime.cjs');
const {
  cases,
  documents,
} = require('../../../../benchmarks/knowbase-policy-dates-v1/corpus.json');
const {
  rules,
  requests,
} = require('../../../../benchmarks/knowbase-policy-dates-v1/prototype-inputs.json');

function* rotations(items) {
  for (let i = 0; i < items.length; i++) {
    const rotated = [...items.slice(i), ...items.slice(0, i)];
    yield rotated;
    yield rotated.toReversed();
  }
}

for (const { id, scenario, pool, expected } of cases) {
  test(scenario + ' / ' + id, () => {
    const input = rules.filter(({ source }) => pool.includes(source));
    const readable = new Set(pool);
    for (const order of rotations(input)) {
      const result = resolveTravelStandard(order, requests[id], readable);
      assert.equal(result.status, expected.status);
      if (expected.status === 'answered') {
        assert.equal(result.amount, expected.amount);
        assert.ok(result.evidence.length > 0);
        assert.ok(
          result.evidence.every((key) => expected.evidence.includes(key)),
        );
        for (const key of result.evidence) {
          const source = documents.find((doc) => doc.id === key);
          assert.ok(source.text.includes(result.amount + '元/晚'));
        }
      }
      if (expected.status === 'conflict') {
        assert.deepEqual(result.evidence, expected.evidence.toSorted());
        assert.deepEqual(result.amounts, [560, 690]);
      }
    }
  });
}

test('metadata aligns with the frozen subjects, data and dates', () => {
  assert.equal(new Set(cases.map(({ id }) => id)).size, 30);
  assert.equal(new Set(documents.map(({ id }) => id[0])).size, 3);
  assert.deepEqual(
    Object.keys(requests).sort(),
    cases.map(({ id }) => id).sort(),
  );
  assert.equal(new Set(rules.map(({ id }) => id)).size, rules.length);
  for (const rule of rules) {
    const doc = documents.find(({ id }) => id === rule.source);
    assert.ok(doc.text.includes(rule.amount + '元/晚'));
    assert.ok(doc.text.includes(rule.role));
    for (const city of rule.cities) assert.ok(doc.text.includes(city));
    if (rule.approved === false) continue;
    assert.ok(!rule.until || rule.until > rule.from);
    if (rule.supersedes)
      assert.ok(rules.some(({ id }) => id === rule.supersedes));
  }
});

test('invalid dates cannot select a clause', () => {
  const pool = new Set(['a-old']);
  for (const date of ['2026-02-29', '2026-04-31', '2026-6-1', '2026-13-01']) {
    assert.deepEqual(
      resolveTravelStandard(rules, { ...requests['a-last'], date }, pool),
      { status: 'invalid-date' },
    );
  }
});

test('a source outside the readable set reveals no amount and creates no visible conflict', () => {
  const result = resolveTravelStandard(
    rules,
    requests['b-overlap'],
    new Set(['b-main', 'c-dec']),
  );
  assert.deepEqual(result, {
    status: 'answered',
    evidence: ['b-main'],
    amount: 560,
  });
  assert.deepEqual(
    resolveTravelStandard(rules, requests['b-overlap'], new Set()),
    { status: 'insufficient' },
  );
});

test('when the replacement is absent from the readable set, an expired source remains expired', () => {
  const visible = new Set(['b-replaced']);
  assert.deepEqual(
    resolveTravelStandard(rules, requests['b-replace-first'], visible),
    { status: 'insufficient' },
  );
  assert.deepEqual(
    resolveTravelStandard(rules, requests['b-replace-last'], visible),
    {
      status: 'answered',
      evidence: ['b-replaced'],
      amount: 390,
    },
  );
});

for (const { caseId, source, claim } of [
  {
    caseId: 'a-first',
    source: 'a-old',
    claim: '2026年7月1日上海住宿上限为500元/晚。',
  },
  {
    caseId: 'a-other-city',
    source: 'a-new',
    claim: '2026年8月10日北京住宿上限为800元/晚。',
  },
  {
    caseId: 'b-draft-ignored',
    source: 'b-draft',
    claim: '2026年6月15日广州正式住宿上限为720元/晚。',
  },
]) {
  test(
    caseId +
      ' / existing literal validator accepts an inapplicable exact quote',
    () => {
      const { parseAnswerOutput } = load('answer/answer-output.js');
      const quote = documents.find(({ id }) => id === source).text;
      const accepted = parseAnswerOutput(
        JSON.stringify({
          status: 'answered',
          claims: [{ text: claim, evidence: [{ sourceId: 'S1', quote }] }],
        }),
        [{ content: quote }],
      );
      assert.equal(accepted.status, 'answered');
      assert.equal(accepted.claims[0].evidence[0].quote, quote);
      assert.ok(
        !cases
          .find(({ id }) => id === caseId)
          .expected.evidence.includes(source),
      );
    },
  );
}
