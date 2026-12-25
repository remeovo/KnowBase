const docLink =
  /\[[^\]\n]+\]\((\/docs\/[a-z0-9/.-]+(?:#[a-z0-9_-]+)?)\)|\{\{<\s*link\s+[^>\n]*?url="(\/docs\/[a-z0-9/.-]+(?:#[a-z0-9_-]+)?)"[^>\n]*>\}\}/giu;

function pathsIn(content, markdownBlocks) {
  return markdownBlocks(content).flatMap(({ kind, text }) => {
    if (!['paragraph', 'list'].includes(kind)) return [];
    if (/<!--|-->|^\s{0,3}>/mu.test(text)) return [];
    const prose = text.replace(/(`+)[^\n]*?\1/gu, '');
    return [...prose.matchAll(docLink)].map((match) => match[1] ?? match[2]);
  });
}

function tokens(text) {
  return new Set(text.toLowerCase().match(/[a-z][a-z0-9-]{2,}/gu));
}

function headingKey(heading) {
  const explicit = /\{#([\w-]+)\}\s*$/u.exec(heading);
  return (
    explicit?.[1] ??
    heading
      .toLowerCase()
      .replace(/[^a-z0-9 -]/gu, '')
      .replace(/\s+/gu, '-')
  );
}

function linkedCandidates(question, baseline, pages, markdownBlocks) {
  const visible = new Map(pages.map((page) => [page.url, page]));
  const existing = new Set(
    baseline.map(({ title, chunkIndex }) => `${title}:${chunkIndex}`),
  );
  const queryTerms = tokens(question);
  const visited = new Set();
  const candidates = [];
  for (const source of baseline) {
    for (const link of pathsIn(source.content, markdownBlocks)) {
      const [slug, anchor] = link.split('#');
      const page = visible.get(`${slug.replace(/\/$/u, '')}/`);
      if (!page || visited.has(page.title) || page.title === source.title)
        continue;
      const options = page.chunks.filter(
        (chunk) =>
          chunk.chunkIndex > 0 &&
          !existing.has(`${page.title}:${chunk.chunkIndex}`) &&
          (!anchor ||
            chunk.headingPath.some(
              (heading) => headingKey(heading) === anchor,
            )),
      );
      const weight = (chunk) => {
        const matches = tokens(
          `${chunk.headingPath.join(' ')} ${chunk.content}`,
        );
        return [...queryTerms].filter((term) => matches.has(term)).length;
      };
      const selected = options.toSorted(
        (left, right) => weight(right) - weight(left),
      )[0];
      if (!selected) continue;
      visited.add(page.title);
      candidates.push({
        ...selected,
        via: { title: source.title, chunkIndex: source.chunkIndex, link },
      });
      if (candidates.length === 2) return candidates;
    }
  }
  return candidates;
}

module.exports = { linkedCandidates };
