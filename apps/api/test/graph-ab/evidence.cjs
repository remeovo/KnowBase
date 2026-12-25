const normalizeText = (text) => String(text).replace(/\s+/gu, ' ').trim();

function summary(path) {
  const entities = path.entities
    .map((entity) => `${entity.name}（${entity.type}）`)
    .join(' -> ');
  const relations = path.relations.map((edge) => edge.type).filter(Boolean);
  return `实体路径：${entities}\n关系：${relations.join('、') || '相关'}`;
}

function graphSlot(item) {
  return JSON.stringify([item.chunkId, item.content]);
}

async function originalEvidence(paths, admitted, readEdge) {
  const anchors = new Set(
    admitted.filter((item) => item.sources.includes('graph')).map(graphSlot),
  );
  const seen = new Set(admitted.map((item) => item.chunkId));
  const accepted = new Set();
  const added = [];
  for (const path of paths) {
    if (!path.relations.length || path.relations.length > 3) continue;
    const slot = graphSlot({
      chunkId: path.relations[0].chunkId,
      content: summary(path),
    });
    if (!anchors.has(slot) || accepted.has(slot)) continue;
    accepted.add(slot);
    const items = await Promise.all(
      path.relations.map(async (edge) => {
        try {
          return await readEdge(edge);
        } catch {
          return null;
        }
      }),
    );
    if (items.some((item) => !item)) continue;
    for (const item of items) {
      if (seen.has(item.chunkId)) continue;
      seen.add(item.chunkId);
      added.push(item);
      if (added.length === 2) return added;
    }
  }
  return added;
}

function covered(proof, items, titles, normalize = normalizeText) {
  return proof.map(([document, quote]) =>
    items.some(
      (item) =>
        item.sourceReference?.contentId &&
        item.sourceReference?.generation &&
        item.sourceReference.version === item.documentVersion &&
        item.sourceReference.chunkIndex === item.chunkIndex &&
        titles[item.documentId] === document &&
        normalize(item.content).includes(normalize(quote)),
    ),
  );
}

module.exports = { covered, normalizeText, originalEvidence };
