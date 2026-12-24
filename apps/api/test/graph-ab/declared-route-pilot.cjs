const assert = require('node:assert/strict');
const { covered } = require('./evidence.cjs');
const {
  annotate,
  normalizeEvidenceSource,
  normalizeSource,
} = require('./declared-route-sources.cjs');

const limits = {
  minIndependentGains: 2,
  sequentialRequests: 32,
  sequentialP95Ms: 500,
  concurrentRequests: 80,
  concurrency: 8,
  concurrentP95Ms: 1000,
};

function extendPilot(corpus, extension) {
  for (const title of Object.keys(extension.documents))
    assert.ok(
      !Object.hasOwn(corpus.documents, title),
      `Duplicate source title: ${title}`,
    );
  const historical = new Set(corpus.flows.map(({ id }) => id));
  for (const flow of extension.flows)
    assert.ok(!historical.has(flow.id), `Duplicate flow: ${flow.id}`);
  return {
    ...corpus,
    documents: { ...corpus.documents, ...extension.documents },
    flows: [...corpus.flows, ...extension.flows],
  };
}

function preparePilot(corpus, parseDeclarations) {
  assert.equal(corpus.schema, 'graph-declared-route-pilot-v1');
  assert.equal(corpus.topK, 3);
  const documents = {};
  const facts = {};
  const upstream = new Set();
  for (const [title, { source, excerpt, declaration }] of Object.entries(
    corpus.documents,
  )) {
    assert.match(
      source,
      /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[a-f0-9]{40}\//u,
    );
    assert.ok(!upstream.has(source), `Shared upstream: ${source}`);
    upstream.add(source);
    assert.ok(excerpt.trim() && !excerpt.includes('Route:'));
    const [fact, extra] = parseDeclarations(declaration);
    assert.ok(fact && !extra && fact.quote === declaration, title);
    facts[title] = fact;
    documents[title] =
      `# ${title}\n\n${excerpt}\n\n${annotate(declaration, excerpt)}\n\nSource: ${source}\n`;
  }
  validateFlows(corpus.flows, facts);
  return {
    ...corpus,
    documents,
    markup: corpus.documents,
    markdown: true,
    restricted: [],
  };
}

function validateFlows(flows, facts) {
  const ids = new Set();
  const used = new Set();
  for (const flow of flows) {
    assert.ok(!ids.has(flow.id) && flow.question && flow.textQualifier);
    ids.add(flow.id);
    assert.ok(flow.documents.length >= 2 && flow.documents.length <= 3);
    let next = flow.request.fromId;
    for (const title of flow.documents) {
      assert.ok(!used.has(title), `Shared document: ${title}`);
      used.add(title);
      const fact = facts[title];
      assert.ok(
        fact && fact.fromId === next && fact.kind === flow.request.kind,
        title,
      );
      next = fact.toId;
    }
    assert.equal(next, flow.request.toId);
  }
  assert.ok(ids.size >= limits.minIndependentGains);
}

function routeControls({ fromId, toId, kind }) {
  return [
    { name: 'reversed', request: { fromId: toId, toId: fromId, kind } },
    {
      name: 'wrong-kind',
      request: {
        fromId,
        toId,
        kind: kind === 'forwards-to' ? 'archives-to' : 'forwards-to',
      },
    },
    {
      name: 'no-path',
      request: { fromId, toId: `${fromId.split('.')[0]}.pilot-missing`, kind },
    },
  ];
}

function proof(flow, markup) {
  return flow.documents.map((title) => [title, markup[title].excerpt]);
}

function coverage(flow, markup, indexed, titles) {
  return covered(proof(flow, markup), indexed, titles, normalizeEvidenceSource);
}

function checkHops(flow, markup, result, titles) {
  const { fromId, toId, kind } = flow.request;
  assert.deepEqual(
    { fromId: result.fromId, toId: result.toId, kind: result.kind },
    flow.request,
  );
  if (result.hops.length !== flow.documents.length) return false;
  const first = result.hops[0];
  if (first.fromId !== fromId || result.hops.at(-1).toId !== toId) return false;
  return result.hops.every((hop, index) => {
    const title = flow.documents[index];
    return (
      titles[hop.documentId] === title &&
      hop.quote === markup[title].declaration &&
      normalizeSource(hop.support?.quote) ===
        normalizeSource(markup[title].excerpt) &&
      hop.sourceReference?.contentId &&
      hop.support.sourceReference?.contentId ===
        hop.sourceReference.contentId &&
      hop.support.sourceReference?.version === hop.sourceReference.version &&
      hop.support.sourceReference?.generation ===
        hop.sourceReference.generation &&
      hop.quote.includes(`[${hop.fromId}|`) &&
      hop.quote.includes(`-> [${hop.toId}|`) &&
      (index === 0 || result.hops[index - 1].toId === hop.fromId)
    );
  });
}

function originalReadback(
  excerpt,
  declaration,
  declarationSource,
  supportSource,
) {
  return (
    normalizeEvidenceSource(supportSource?.excerpt).includes(
      normalizeSource(excerpt),
    ) &&
    normalizeEvidenceSource(declarationSource?.excerpt).includes(declaration)
  );
}

function latency(values) {
  if (!values.length) return { count: 0, p50: null, p95: null, max: null };
  const sorted = [...values].sort((left, right) => left - right);
  const percentile = (fraction) =>
    sorted[Math.ceil(fraction * sorted.length) - 1];
  return {
    count: sorted.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: sorted.at(-1),
  };
}

function gate(flows, passes, measurements, { endpointText = false } = {}) {
  const full = (values) => values.length > 0 && values.every(Boolean);
  const textArms = [
    'baseline',
    'text',
    'answerBaseline',
    ...(endpointText ? ['endpointText'] : []),
  ];
  const regressions = [];
  const gains = [];
  const failures = [];
  for (const { id, documents } of flows) {
    const rows = passes.map((pass) => pass.filter((row) => row.id === id));
    if (passes.length !== 2 || rows.some((group) => group.length !== 1)) {
      failures.push(id);
      continue;
    }
    const expected = rows.flat();
    const wellFormed = expected.every((row) =>
      [...textArms.map((arm) => row[arm]), row.graph].every(
        (hits) =>
          Array.isArray(hits) &&
          hits.length === documents.length &&
          hits.every((hit) => typeof hit === 'boolean'),
      ),
    );
    if (!wellFormed) {
      failures.push(id);
      continue;
    }
    if (
      expected.some(
        ({ graph, exact, falsePaths, readback }) =>
          !exact ||
          !readback ||
          falsePaths !== 0 ||
          graph.length !== documents.length ||
          !full(graph),
      )
    )
      failures.push(id);
    if (
      expected.some((row) =>
        row.baseline.some((seen, index) => seen && !row.graph[index]),
      )
    )
      regressions.push(id);
    if (
      expected.every(
        (row) =>
          full(row.graph) &&
          row.exact &&
          row.readback &&
          row.falsePaths === 0 &&
          textArms.every((arm) => !full(row[arm])),
      )
    )
      gains.push(id);
  }
  const performance =
    measurements.sequential.count === limits.sequentialRequests &&
    measurements.concurrent.count === limits.concurrentRequests &&
    measurements.sequential.p95 <= limits.sequentialP95Ms &&
    measurements.concurrent.p95 <= limits.concurrentP95Ms &&
    measurements.failures === 0;
  const evidence =
    failures.length === 0 &&
    regressions.length === 0 &&
    gains.length >= limits.minIndependentGains;
  return {
    gains,
    regressions,
    failures,
    evidence,
    performance,
    releaseEligible: false,
  };
}

module.exports = {
  extendPilot,
  validateFlows,
  preparePilot,
  routeControls,
  proof,
  coverage,
  checkHops,
  originalReadback,
  latency,
  gate,
  limits,
};
