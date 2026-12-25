const { isDeepStrictEqual } = require('node:util');
const { replaceable } = require('./balanced-endpoint-probe.cjs');

function sameSource(left, right) {
  return (
    left.content === right.content &&
    left.documentId === right.documentId &&
    isDeepStrictEqual(left.sourceReference, right.sourceReference)
  );
}

function curatedWindow(baseline, proved, fits) {
  if (!proved.length) return baseline;
  const evidence = new Map();
  for (const source of proved) {
    const previous = evidence.get(source.chunkId);
    if (
      !source.chunkId ||
      !source.sourceReference ||
      !source.directedRouteQuotes?.length ||
      (previous && !sameSource(previous, source))
    )
      return baseline;
    evidence.set(source.chunkId, {
      ...source,
      directedRouteQuotes: [
        ...new Set([
          ...(previous?.directedRouteQuotes ?? []),
          ...source.directedRouteQuotes,
        ]),
      ],
    });
  }
  const existing = new Map(baseline.map((source) => [source.chunkId, source]));
  if (
    [...evidence].some(
      ([id, source]) =>
        existing.has(id) && !sameSource(existing.get(id), source),
    )
  )
    return baseline;
  const additions = [...evidence.values()].filter(
    (source) => !existing.has(source.chunkId),
  );
  const removable = replaceable(baseline).filter(
    (source) => !evidence.has(source.chunkId),
  );
  if (additions.length > 2 || additions.length > removable.length)
    return baseline;
  const removed = new Set(removable.slice(0, additions.length));
  const items = [
    ...baseline
      .filter((source) => !removed.has(source))
      .map((source) => {
        const proved = evidence.get(source.chunkId);
        return proved
          ? {
              ...source,
              directedRouteQuotes: proved.directedRouteQuotes,
              sourceRevisions: proved.sourceRevisions,
              sourceIndexRevisions: proved.sourceIndexRevisions,
            }
          : source;
      }),
    ...additions,
  ];
  return fits(items) ? items : baseline;
}

module.exports = { curatedWindow };
