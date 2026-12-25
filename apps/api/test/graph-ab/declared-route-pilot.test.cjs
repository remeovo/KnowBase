const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  extendPilot,
  checkHops,
  coverage,
  gate,
  latency,
  limits,
  originalReadback,
  preparePilot,
  routeControls,
} = require('./declared-route-pilot.cjs');
const corpus = require('../../../../benchmarks/graph-declared-route-pilot-v1/corpus.json');
const extension = require('../../../../benchmarks/graph-declared-route-pilot-v2/extension.json');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');

const { routeFacts } = load('pipeline/kg/route-facts.js');
const data = preparePilot(corpus, routeFacts);

test('preserves the frozen controls and adds a new workflow with distinct pinned sources', () => {
  const expanded = extendPilot(corpus, extension);
  const trial = preparePilot(expanded, routeFacts);
  assert.deepEqual(trial.flows.slice(0, corpus.flows.length), corpus.flows);
  assert.equal(trial.flows.length, corpus.flows.length + 1);
  assert.deepEqual(trial.flows.at(-1), extension.flows[0]);
  assert.throws(
    () => extendPilot(corpus, { ...extension, documents: corpus.documents }),
    /Duplicate source title/u,
  );
  assert.throws(
    () => extendPilot(corpus, { ...extension, flows: corpus.flows }),
    /Duplicate flow/u,
  );
});

test('the two workflows are independent, directed, and pinned to distinct sources', () => {
  assert.equal(Object.keys(data.documents).length, 4);
  for (const flow of data.flows) {
    assert.equal(flow.documents.length, 2);
    assert.notEqual(flow.request.fromId, flow.request.toId);
    assert.equal(
      routeControls(flow.request)[0].request.fromId,
      flow.request.toId,
    );
  }
  const duplicate = structuredClone(corpus);
  duplicate.flows[1].documents = duplicate.flows[0].documents;
  assert.throws(() => preparePilot(duplicate, routeFacts), /Shared document/u);
  const malformed = structuredClone(corpus);
  malformed.flows[0].documents.reverse();
  assert.throws(() => preparePilot(malformed, routeFacts));
});

test('matching declarations alone are not enough to score an original source', () => {
  const flow = data.flows[0];
  const titles = Object.fromEntries(
    flow.documents.map((title, index) => [index, title]),
  );
  const hops = flow.documents.map((title, index) => {
    const { quote, fromId, toId } = routeFacts(
      data.markup[title].declaration,
    )[0];
    const sourceReference = {
      contentId: 'body',
      version: 1,
      generation: 'rag',
      chunkIndex: 1,
    };
    return {
      documentId: String(index),
      quote,
      fromId,
      toId,
      sourceReference,
      support: {
        quote: data.markup[title].excerpt,
        sourceReference: { ...sourceReference, chunkIndex: 0 },
      },
    };
  });
  const result = { ...flow.request, hops };
  assert.equal(checkHops(flow, data.markup, result, titles), true);
  assert.equal(
    checkHops(flow, data.markup, { ...result, hops: hops.slice(0, 1) }, titles),
    false,
  );
  assert.equal(
    checkHops(
      flow,
      data.markup,
      { ...result, hops: hops.toReversed() },
      titles,
    ),
    false,
  );
  const { excerpt, declaration } = data.markup[flow.documents[0]];
  assert.equal(
    originalReadback(
      excerpt,
      declaration,
      { excerpt: declaration },
      { excerpt: `Route-Support: ${excerpt}` },
    ),
    false,
  );
  assert.equal(
    originalReadback(
      excerpt,
      declaration,
      { excerpt: declaration },
      { excerpt },
    ),
    true,
  );
  assert.deepEqual(
    coverage(
      flow,
      data.markup,
      [
        {
          ...hops[0],
          documentVersion: 1,
          chunkIndex: 1,
          content: `${declaration}\nRoute-Support: ${excerpt}`,
        },
      ],
      titles,
    ),
    [false, false],
  );
});

function successfulRows() {
  return [0, 1].map(() =>
    data.flows.map(({ id }) => ({
      id,
      baseline: [true, false],
      text: [false, true],
      answerBaseline: [false, true],
      graph: [true, true],
      exact: true,
      readback: true,
      falsePaths: 0,
    })),
  );
}

const timing = {
  sequential: latency(Array(limits.sequentialRequests).fill(40)),
  concurrent: latency(Array(limits.concurrentRequests).fill(100)),
  failures: 0,
};

test('quality gate requires stable gains over both text controls without false paths or evidence loss', () => {
  const rows = successfulRows();
  const valid = gate(data.flows, rows, timing);
  assert.equal(valid.evidence, true);
  assert.equal(valid.performance, true);
  assert.equal(valid.releaseEligible, false);
  rows[0][0].text = [true, true];
  const tie = gate(data.flows, rows, timing);
  assert.equal(tie.gains.length, 1);
  assert.equal(tie.evidence, false);
  rows[0][0].falsePaths = 1;
  rows[1][1].graph = [false, true];
  const regression = gate(data.flows, rows, timing);
  assert.deepEqual(regression.regressions, [data.flows[1].id]);
  assert.deepEqual(
    regression.failures,
    data.flows.map(({ id }) => id),
  );
  const missing = successfulRows();
  missing[0][0].baseline = [];
  assert.equal(gate(data.flows, missing, timing).evidence, false);
  assert.equal(gate(data.flows, missing.slice(0, 1), timing).evidence, false);
});

test('the endpoint control is mandatory once selected, without invalidating historical reports', () => {
  const rows = successfulRows();
  const options = { endpointText: true };
  assert.equal(gate(data.flows, rows, timing).evidence, true);
  assert.equal(gate(data.flows, rows, timing, options).evidence, false);
  for (const row of rows.flat()) row.endpointText = [true, false];
  assert.equal(gate(data.flows, rows, timing, options).evidence, true);
  rows[0][0].endpointText = [true, true];
  assert.deepEqual(gate(data.flows, rows, timing, options).gains, [
    data.flows[1].id,
  ]);
});

test('missing samples, timeouts, and exceeded p95 do not pass performance', () => {
  const slow = {
    ...timing,
    concurrent: latency(
      Array(limits.concurrentRequests).fill(limits.concurrentP95Ms + 1),
    ),
  };
  const incomplete = { ...timing, sequential: latency([]) };
  for (const bad of [slow, incomplete, { ...timing, failures: 1 }])
    assert.equal(gate(data.flows, successfulRows(), bad).performance, false);
  assert.deepEqual(latency([20, 30, 10]), {
    count: 3,
    p50: 20,
    p95: 30,
    max: 30,
  });
});
