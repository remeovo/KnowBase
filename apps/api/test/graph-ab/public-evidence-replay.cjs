const assert = require("node:assert/strict");
const { normalizeText } = require("./evidence.cjs");
const { linkedCandidates } = require("./public-link-candidates.cjs");
const {
  graphEvidence,
  scanPublicFacts,
} = require("./public-natural-candidates.cjs");

const chunkKey = ({ title, chunkIndex }) => `${title}:${chunkIndex}`;
const score = (proof, sources) =>
  proof.map(([title, quote]) =>
    sources.some(
      (source) =>
        source.title === title &&
        normalizeText(source.content).includes(normalizeText(quote)),
    ),
  );

function replaceEvidence(question, baseline, proposed, fits) {
  const present = new Set(baseline.map(chunkKey));
  const additions = [];
  for (const item of proposed) {
    const key = chunkKey(item);
    if (present.has(key)) continue;
    present.add(key);
    additions.push(item);
  }
  if (
    !additions.length ||
    additions.length > 2 ||
    additions.length > Math.floor(baseline.length / 2)
  )
    return baseline;
  const replaceable = baseline
    .slice(Math.ceil(baseline.length / 2))
    .filter((source) => !source.sources?.includes("graph"))
    .slice(-additions.length);
  if (replaceable.length !== additions.length) return baseline;
  const removed = new Set(replaceable);
  const next = [
    ...baseline.filter((source) => !removed.has(source)),
    ...additions,
  ];
  return fits(question, next) ? next : baseline;
}

function compareEvidence({
  cases,
  windows,
  pages,
  markdownBlocks,
  routeEndpoints,
  fits,
  bridgeIndex,
}) {
  assert.equal(new Set(pages.map(({ title }) => title)).size, pages.length);
  const available = new Map(
    pages.flatMap(({ chunks }) =>
      chunks.map((chunk) => [chunkKey(chunk), chunk]),
    ),
  );
  const facts = scanPublicFacts(pages, markdownBlocks);
  const rows = [];
  for (const { id, baseline, expected } of windows) {
    const item = cases.find((entry) => entry.id === id);
    assert.ok(item && ["identity", "temporal"].includes(item.group), id);
    const exact = baseline.map((source) => {
      const chunk = available.get(chunkKey(source));
      assert.ok(
        chunk && chunk.content === source.content,
        `${id}: frozen chunk mismatch ${chunkKey(source)}`,
      );
      return chunk;
    });
    assert.ok(
      fits(item.question, exact),
      `${id}: baseline exceeds replay budget`,
    );
    const baselineCoverage = score(item.proof, exact);
    assert.deepEqual(
      baselineCoverage,
      expected,
      `${id}: persisted score mismatch`,
    );
    const link = linkedCandidates(item.question, exact, pages, markdownBlocks);
    const route = graphEvidence(
      item.question,
      routeEndpoints(item.question),
      facts,
    );
    assert.ok(
      route.every((fact) => fact.source.content.includes(fact.excerpt)),
    );
    const linkWindow = replaceEvidence(item.question, exact, link, fits);
    const graphWindow = replaceEvidence(
      item.question,
      exact,
      route.map(({ source }) => source),
      fits,
    );
    const added = (sources) =>
      sources
        .filter(
          (source) =>
            !exact.some((before) => chunkKey(before) === chunkKey(source)),
        )
        .map(chunkKey);
    const extra = bridgeIndex?.(item.question, exact);
    const controls =
      extra &&
      Object.fromEntries(
        ["lexical", "bridge"].map((key) => {
          const selected = replaceEvidence(
            item.question,
            exact,
            extra[key],
            fits,
          );
          return [
            key,
            { coverage: score(item.proof, selected), added: added(selected) },
          ];
        }),
      );
    rows.push({
      id,
      ...(extra && {
        textNavigation: { ...controls, terms: extra.bridgeTerms },
      }),
      baselineCoverage,
      linkCoverage: score(item.proof, linkWindow),
      graphCoverage: score(item.proof, graphWindow),
      linkAdded: added(linkWindow),
      graphAdded: added(graphWindow),
      links: link.map((source) => ({
        chunk: chunkKey(source),
        via: source.via,
      })),
      route: route.map(({ from, kind, to, source }) => ({
        from,
        kind,
        to,
        chunk: chunkKey(source),
      })),
    });
  }
  return {
    rows,
    facts: facts.map(({ from, kind, to, source }) => ({
      from,
      kind,
      to,
      chunk: chunkKey(source),
    })),
  };
}

module.exports = { compareEvidence, replaceEvidence };
