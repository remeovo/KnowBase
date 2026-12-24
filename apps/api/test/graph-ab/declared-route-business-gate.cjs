const assert = require('node:assert/strict');
const { gate, limits, routeControls } = require('./declared-route-pilot.cjs');

const textArms = ['baseline', 'text', 'answerBaseline', 'endpointText'];

function indexPasses(flows, passes, withGraph) {
  assert.ok(
    Array.isArray(passes) && passes.length === 2,
    'Expected two snapshot passes',
  );
  const expected = new Map(flows.map((flow) => [flow.id, flow]));
  return Array.from(passes, (pass) => {
    assert.ok(
      Array.isArray(pass) && pass.length === expected.size,
      'Incomplete snapshot pass',
    );
    const indexed = new Map();
    for (const row of pass) {
      const flow = expected.get(row?.id);
      assert.ok(
        flow && !indexed.has(row.id),
        'Unexpected or duplicate workflow row',
      );
      const completeHits = (hits) =>
        Array.isArray(hits) &&
        hits.length === flow.documents.length &&
        Array.from(hits).every((hit) => typeof hit === 'boolean');
      assert.ok(
        textArms.every((arm) => completeHits(row[arm])),
        'Invalid text coverage row',
      );
      if (withGraph) {
        assert.ok(
          typeof row.discovery?.complete === 'boolean' &&
            Number.isInteger(row.discovery.hiddenPaths) &&
            row.discovery.hiddenPaths >= 0 &&
            Number.isFinite(row.discovery.ms) &&
            row.discovery.ms >= 0,
          'Missing or invalid graph search verification',
        );
        assert.ok(
          typeof row.exact === 'boolean' && typeof row.readback === 'boolean',
          'Invalid graph verification row',
        );
        assert.ok(
          completeHits(row.graph) ||
            (!row.exact &&
              !row.readback &&
              Array.isArray(row.graph) &&
              row.graph.length === 0),
          'Invalid graph coverage row',
        );
        assert.deepEqual(
          row.negative?.map(({ name }) => name),
          [
            ...routeControls(flow.request).map(({ name }) => name),
            'other-team',
          ],
          'Missing negative controls',
        );
        assert.ok(
          row.negative.every(({ hops }) => Number.isInteger(hops) && hops >= 0),
          'Invalid negative control',
        );
        assert.equal(
          row.falsePaths,
          row.negative.filter(({ hops }) => hops !== 0).length,
          'Inconsistent negative controls',
        );
      }
      indexed.set(row.id, row);
    }
    return indexed;
  });
}

function compareSnapshots(flows, original, candidate, timing) {
  const cleanPasses = indexPasses(flows, original, false);
  const markedPasses = indexPasses(flows, candidate, true);
  for (const sample of [timing?.sequential, timing?.concurrent])
    assert.ok(
      Number.isInteger(sample?.count) &&
        sample.count >= 0 &&
        (sample.count === 0
          ? sample.p95 === null
          : Number.isFinite(sample.p95) && sample.p95 >= 0),
      'Invalid latency sample',
    );
  assert.ok(
    Number.isInteger(timing?.failures) && timing.failures >= 0,
    'Invalid latency failure count',
  );
  const validated = gate(flows, candidate, timing, { endpointText: true });
  const cleanRegressions = [];
  const discoveryFailures = [];
  const stableGains = [];
  for (const { id } of flows) {
    const failedDiscovery = markedPasses.some((pass) => {
      const { complete, hiddenPaths } = pass.get(id).discovery;
      return !complete || hiddenPaths !== 0;
    });
    if (failedDiscovery) discoveryFailures.push(id);
    const losesCleanHit = cleanPasses.some((pass, round) =>
      pass
        .get(id)
        .baseline.some(
          (hit, index) => hit && !markedPasses[round].get(id).graph[index],
        ),
    );
    if (losesCleanHit) cleanRegressions.push(id);
    if (
      !failedDiscovery &&
      validated.gains.includes(id) &&
      cleanPasses.every((pass) =>
        textArms.every((arm) => pass.get(id)[arm].includes(false)),
      )
    )
      stableGains.push(id);
  }
  return {
    ...validated,
    cleanRegressions,
    discoveryFailures,
    stableGains,
    passesEvidenceGate:
      validated.evidence &&
      cleanRegressions.length === 0 &&
      discoveryFailures.length === 0 &&
      stableGains.length >= limits.minIndependentGains,
  };
}

module.exports = { compareSnapshots };
