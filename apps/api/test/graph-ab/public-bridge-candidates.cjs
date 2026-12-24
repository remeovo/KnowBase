const STOP = new Set(
  "and are but can does during for from has have how into its not only that the their them then these they this those through use used uses was were what when where which while who will with without".split(
    " ",
  ),
);
const terms = (text) =>
  new Set(
    (text.toLowerCase().match(/[a-z][a-z0-9-]{2,}/gu) ?? []).filter(
      (term) => !STOP.has(term),
    ),
  );
const keyOf = ({ title, chunkIndex }) => JSON.stringify([title, chunkIndex]);

function createBridgeIndex(pages, markdownBlocks) {
  const chunks = [];
  const documents = new Map();
  for (const { title, chunks: pageChunks } of pages) {
    for (const source of pageChunks) {
      const words = terms(
        markdownBlocks(source.content)
          .filter(({ kind }) => kind === "paragraph" || kind === "list")
          .map(({ text }) => text)
          .join(" "),
      );
      if (!words.size) continue;
      chunks.push({ source, words });
      for (const word of words) {
        if (!documents.has(word)) documents.set(word, new Set());
        documents.get(word).add(title);
      }
    }
  }
  const byKey = new Map(chunks.map((item) => [keyOf(item.source), item]));
  const idf = (word) =>
    Math.log1p(pages.length / (documents.get(word)?.size ?? 1));

  return (question, baseline) => {
    const query = terms(question);
    const present = new Set(baseline.map(keyOf));
    const seeds = baseline.slice(0, 3).flatMap((source) => {
      const item = byKey.get(keyOf(source));
      return item?.source.content === source.content ? [item] : [];
    });
    const related = new Set();
    for (const { words } of seeds) {
      if (![...query].some((word) => words.has(word))) continue;
      for (const word of words) {
        const frequency = documents.get(word).size;
        if (!query.has(word) && frequency >= 2 && frequency <= 5)
          related.add(word);
      }
    }
    const bridges = [...related]
      .sort(
        (left, right) => idf(right) - idf(left) || left.localeCompare(right),
      )
      .slice(0, 4);
    const eligible = chunks.flatMap(({ source, words }) => {
      if (present.has(keyOf(source))) return [];
      const overlap = [...query].filter((word) => words.has(word));
      if (!overlap.length) return [];
      return [
        {
          source,
          lexical: overlap.reduce((score, word) => score + idf(word), 0),
          cross: bridges.filter((word) => words.has(word)).length,
        },
      ];
    });
    const select = (useBridges) => {
      const titles = new Set();
      const rank = (item) => item.lexical + (useBridges ? 0.5 * item.cross : 0);
      return eligible
        .toSorted((left, right) => rank(right) - rank(left))
        .flatMap(({ source }) => {
          if (titles.has(source.title)) return [];
          titles.add(source.title);
          return [source];
        })
        .slice(0, 2);
    };
    return {
      lexical: select(false),
      bridge: select(true),
      bridgeTerms: bridges,
    };
  };
}

module.exports = { createBridgeIndex };
