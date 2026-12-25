const policy = 'two-endpoints-two-replacements-v1';

function replaceable(items) {
  const primary = items.filter(
    (item) => item.contextOrigin?.kind !== 'parent-neighbor',
  );
  const protectedItems = new Set(
    primary.slice(0, Math.ceil(primary.length / 2)),
  );
  const ranked = items
    .toReversed()
    .filter(
      (item) =>
        item.sourceReference &&
        !protectedItems.has(item) &&
        !item.sources?.includes('graph'),
    );
  const neighbor = (item) => item.contextOrigin?.kind === 'parent-neighbor';
  return [
    ...ranked.filter(neighbor),
    ...ranked.filter((item) => !neighbor(item)),
  ];
}

function prepareBalancedEndpointProbe(context, hybrid, validate, endpointsFor) {
  return async (question, baseline, user) => {
    const endpoints = endpointsFor(question);
    const removable = replaceable(baseline.items);
    if (!endpoints || !removable.length)
      return { candidate: baseline, requests: 0 };
    let requests = 0;
    try {
      const existing = new Set(baseline.items.map(({ chunkId }) => chunkId));
      let candidate = baseline;
      let replaced = 0;
      for (const endpoint of endpoints) {
        if (replaced === removable.length) break;
        const token = new RegExp(
          `(?<![\\w.-])${endpoint.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w.-])`,
          'iu',
        );
        requests++;
        const { items } = await hybrid.search(
          { query: endpoint, topK: 5 },
          user,
        );
        const represented = new Set(
          candidate.items.map(({ documentId }) => documentId),
        );
        const matches = items.filter(
          (item) =>
            item.sourceReference &&
            item.chunkId &&
            !existing.has(item.chunkId) &&
            !item.sources?.includes('graph') &&
            token.test(`${item.title}\n${item.content ?? ''}`),
        );
        const source =
          matches.find((item) => !represented.has(item.documentId)) ??
          matches[0];
        if (!source) continue;
        await validate(source, user);
        const kept = {
          ...candidate,
          items: candidate.items.filter((item) => item !== removable[replaced]),
        };
        const proposal = context.supplement(question, kept, [source]);
        if (
          proposal.items.length !== baseline.items.length ||
          proposal.items.at(-1) !== source
        )
          continue;
        candidate = proposal;
        existing.add(source.chunkId);
        replaced++;
      }
      return { candidate, requests };
    } catch {
      return { candidate: baseline, requests, failure: true };
    }
  };
}

module.exports = { policy, prepareBalancedEndpointProbe, replaceable };
