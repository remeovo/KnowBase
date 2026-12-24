function scoreNaturalEdges(expected, actual) {
  const key = ({ from, to, kind, quote, document }) =>
    JSON.stringify([from, to, kind, document, quote]);
  const expectedKeys = new Set(Object.values(expected).map(key));
  const actualKeys = new Set(actual.map(key));
  const missing = Object.entries(expected)
    .filter(([, edge]) => !actualKeys.has(key(edge)))
    .map(([id]) => id);
  return {
    expected: expectedKeys.size,
    extracted: actualKeys.size,
    matched: expectedKeys.size - missing.length,
    missing,
    unlisted: actual.filter((edge) => !expectedKeys.has(key(edge))),
  };
}

module.exports = { scoreNaturalEdges };
