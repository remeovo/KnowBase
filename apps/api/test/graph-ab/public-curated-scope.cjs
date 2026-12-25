const assert = require('node:assert/strict');

const scopes = Object.freeze({
  'rollout-ownership': {
    endpoints: ['deployment', 'pod'],
    kinds: ['curated-rolls-out', 'curated-owns'],
    signals: [
      /滚动|更新|\broll(?:ing)?[- ]?(?:out|update)\b/iu,
      /所有者|归属|归哪个|拥有|\bowner(?:ship|references)?\b/iu,
    ],
  },
  'ingress-backend-discovery': {
    endpoints: ['ingress', 'pod'],
    kinds: [
      'curated-exposes',
      'curated-updates-discovery',
      'curated-describes-backend',
    ],
    signals: [
      /后端列表|后端发现|\b(?:endpoint(?:slice)?s?|selector|backend discovery)\b/iu,
      /流量|转发|\b(?:traffic|forwarding|routing)\b/iu,
    ],
  },
});
const conflicting =
  /\b(?:dns|readiness|liveness|health probes?)\b|域名解析|就绪|存活|健康检查|不是问|不讨论|\bnot asking\b/iu;
const same = (left, right) =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

function selectScope(question, endpointsFor) {
  if (conflicting.test(question)) return null;
  const endpoints = endpointsFor(question);
  if (!endpoints) return null;
  const choices = Object.entries(scopes).filter(
    ([, profile]) =>
      same(profile.endpoints, endpoints) &&
      profile.signals.every((signal) => signal.test(question)),
  );
  return choices.length === 1 ? choices[0][0] : null;
}

const anchorKey = ({ documentId, version, generation, chunkId, quote }) =>
  JSON.stringify([documentId, version, generation, chunkId, quote]);

function evidenceReader(readRoutes, scopesFor, reviewed) {
  return async (from, to, visibleScope, options) => {
    const profile = scopesFor();
    if (!profile || !Object.hasOwn(scopes, profile)) return [];
    const registered = reviewed().get(profile);
    const { endpoints, kinds } = scopes[profile];
    if (!registered || !same(endpoints, [from, to])) return [];
    const paths = await readRoutes(from, to, visibleScope, {
      ...options,
      kinds,
    });
    if (
      paths.length !== 1 ||
      !same(paths[0].map(anchorKey), registered.hops.map(anchorKey))
    )
      return [];
    return [[...paths[0], ...registered.supports]];
  };
}

function createReviewRegister(entries) {
  assert.ok(
    Array.isArray(entries) && entries.length === Object.keys(scopes).length,
  );
  const register = new Map();
  for (const { profile, hops, supports } of entries) {
    assert.ok(Object.hasOwn(scopes, profile) && !register.has(profile));
    assert.ok(
      Array.isArray(hops) && Array.isArray(supports) && supports.length <= 2,
    );
    assert.ok(
      same(
        scopes[profile].kinds,
        hops.map(({ kind }) => kind),
      ),
    );
    const seen = new Set();
    for (const reference of [...hops, ...supports]) {
      const { documentId, version, generation, chunkId, quote } = reference;
      const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
      assert.match(documentId, uuid);
      assert.match(generation, uuid);
      assert.equal(version, 1);
      assert.ok(
        chunkId.startsWith(`${documentId}:v${version}:c`) &&
          chunkId.endsWith(`:${generation}`),
      );
      assert.ok(
        quote.trim() === quote &&
          quote.length > 0 &&
          quote.length <= 1000 &&
          !/[\r\n]/u.test(quote),
      );
      const key = anchorKey(reference);
      assert.ok(!seen.has(key));
      seen.add(key);
    }
    register.set(profile, { hops, supports });
  }
  return register;
}

module.exports = {
  anchorKey,
  createReviewRegister,
  evidenceReader,
  scopes,
  selectScope,
};
