const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');

function prepareEndpointProbe(
  contextBuilder,
  hybrid,
  validate,
  routeEndpoints = load('graph/directed-route-evidence.service.js')
    .routeEndpoints,
) {
  return async (question, baseline, user) => {
    const endpoints = routeEndpoints(question);
    if (!endpoints) return baseline;
    const anchor = endpoints[0];
    const token = new RegExp(
      `(?<![\\w.-])${anchor.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w.-])`,
      'iu',
    );
    const seen = new Set(baseline.items.map((item) => item.chunkId));
    const { items } = await hybrid.search({ query: anchor, topK: 3 }, user);
    const source = items.find(
      (item) =>
        item.sourceReference &&
        item.chunkId &&
        !seen.has(item.chunkId) &&
        token.test(item.content ?? ''),
    );
    if (!source) return baseline;
    await validate(source, user);
    const removable = baseline.items.findLastIndex(
      (item) => item.contextOrigin?.kind === 'parent-neighbor',
    );
    if (baseline.items.length >= 10 && removable < 0) return baseline;
    const kept =
      baseline.items.length >= 10
        ? {
            ...baseline,
            items: baseline.items.filter((_, index) => index !== removable),
          }
        : baseline;
    const candidate = contextBuilder.supplement(question, kept, [source]);
    return candidate.items.some((item) => item.chunkId === source.chunkId)
      ? candidate
      : baseline;
  };
}

module.exports = { prepareEndpointProbe };
