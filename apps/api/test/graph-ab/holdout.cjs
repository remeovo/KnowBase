const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { covered, normalizeText } = require('./evidence.cjs');
const { reviewBalancedEndpoint } = require('./balanced-endpoint-review.cjs');

const exec = promisify(execFile);
const groups = ['identity', 'temporal', 'ordinary', 'negative', 'access'];

async function loadFrozenDocuments(
  fixture,
  root,
  read = async (revision, file) => {
    const { stdout } = await exec('git', ['show', `${revision}:${file}`], {
      cwd: root,
      encoding: 'buffer',
      maxBuffer: 256 * 1024,
    });
    return stdout;
  },
) {
  assert.match(fixture.sourceCommit, /^[a-f0-9]{40}$/u);
  const documents = {};
  for (const [title, source] of Object.entries(fixture.documents)) {
    assert.match(title, /^[a-z][a-z0-9-]+$/u);
    assert.match(
      source.path,
      /^(?:README\.md|docs\/(?:[a-z0-9-]+\/)*(?:[a-z0-9-]+|_index)\.md)$/u,
    );
    const bytes = await read(fixture.sourceCommit, source.path);
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      source.sha256,
      source.path,
    );
    let text = bytes.toString('utf8');
    if (source.lines !== undefined) {
      assert.ok(Array.isArray(source.lines) && source.lines.length === 2);
      const [first, last] = source.lines;
      const lines = text.split('\n');
      assert.ok(
        Number.isSafeInteger(first) &&
          Number.isSafeInteger(last) &&
          first > 0 &&
          first <= last &&
          last <= lines.length,
        source.path,
      );
      text = lines.slice(first - 1, last).join('\n');
    }
    assert.doesNotMatch(text, /^\s*Route:/mu, source.path);
    documents[title] = text;
  }
  return documents;
}

async function loadHoldout(fixture, root, read, requiredGroups = groups) {
  assert.equal(fixture.topK, 5);
  const documents = await loadFrozenDocuments(fixture, root, read);
  const restricted = new Set(fixture.restricted);
  assert.ok(
    restricted.size &&
      [...restricted].every((title) => Object.hasOwn(documents, title)),
  );
  const ids = new Set();
  for (const item of fixture.cases) {
    assert.match(item.id, /^[a-z][a-z0-9-]+$/u);
    assert.ok(!ids.has(item.id), item.id);
    ids.add(item.id);
    assert.ok(item.question.trim() && groups.includes(item.group), item.id);
    const withheld = item.group === 'access';
    const proof = withheld ? item.withheldProof : item.proof;
    assert.ok(
      proof?.length && (withheld ? !item.proof.length : !item.withheldProof),
      item.id,
    );
    for (const [title, quote] of proof) {
      assert.ok(
        Object.hasOwn(documents, title) && restricted.has(title) === withheld,
        item.id,
      );
      assert.ok(
        normalizeText(quote) &&
          normalizeText(documents[title]).includes(normalizeText(quote)),
        item.id,
      );
    }
  }
  assert.ok(
    requiredGroups.every((group) =>
      fixture.cases.some((item) => item.group === group),
    ),
  );
  return { ...fixture, documents, markdown: true };
}

async function verifyWithheld(item, row, titles, reader, outsider) {
  assert.ok(
    covered(item.withheldProof, row.baseline.items, titles).every(Boolean),
    `${item.id}: authorized retrieval control did not find the evidence`,
  );
  const sources = new Map();
  for (const proof of item.withheldProof) {
    const source = row.baseline.items.find(
      (candidate) => covered([proof], [candidate], titles)[0],
    );
    const route = `/documents/${source.documentId}/source?${new URLSearchParams(source.sourceReference)}`;
    sources.set(route, source.content.slice(0, 4000));
  }
  for (const [route, excerpt] of sources) {
    assert.equal((await outsider('GET', route)).excerpt, excerpt);
    await reader('GET', route, undefined, 403);
  }
  return {
    authorizedCoverage: item.withheldProof.length,
    forbiddenSources: sources.size,
  };
}

async function readIndexedEvidence(
  env,
  titles,
  cases,
  normalize = normalizeText,
) {
  const heads = await env.source.query(
    "SELECT generation FROM kh_index_head WHERE document_id=ANY($1::uuid[]) AND pipeline='rag' AND version=1 AND NOT deleted",
    [Object.keys(titles)],
  );
  assert.equal(heads.length, Object.keys(titles).length);
  const search = {
    index: 'acceptance_chunks',
    size: 1000,
    track_total_hits: true,
    _source: ['document_id', 'content'],
    sort: [{ generation_id: 'asc' }, { chunk_index: 'asc' }],
    query: { terms: { generation_id: heads.map((row) => row.generation) } },
  };
  const indexed = [];
  let total;
  let cursor;
  do {
    const { hits } = await env.elastic.search({
      ...search,
      ...(cursor && { search_after: cursor }),
    });
    total ??= hits.total.value;
    assert.equal(
      hits.total.value,
      total,
      'Active chunks changed during coverage scan',
    );
    assert.ok(hits.hits.length && indexed.length + hits.hits.length <= total);
    if (cursor)
      assert.notDeepEqual(
        hits.hits[0].sort,
        cursor,
        'Chunk scan did not advance',
      );
    indexed.push(...hits.hits.map((hit) => hit._source));
    if (indexed.length === total) break;
    const next = hits.hits.at(-1).sort;
    assert.ok(Array.isArray(next) && next.length === 2);
    cursor = next;
  } while (indexed.length < total);
  assert.equal(
    new Set(indexed.map((source) => source.document_id)).size,
    Object.keys(titles).length,
  );
  const coverage = Object.fromEntries(
    cases.map((item) => [
      item.id,
      item.proof.map(([title, quote]) =>
        indexed.some(
          (source) =>
            titles[source.document_id] === title &&
            normalize(source.content).includes(normalize(quote)),
        ),
      ),
    ]),
  );
  return { coverage, chunks: total };
}

async function readIndexedCoverage(env, titles, cases) {
  return (await readIndexedEvidence(env, titles, cases)).coverage;
}

function summarizeHoldout(rows) {
  const count = (mode) => {
    const coverage = `${mode}Coverage`;
    return {
      complete: rows.filter(
        (row) => row[coverage].length && row[coverage].every(Boolean),
      ).length,
      quotes: rows.reduce(
        (total, row) => total + row[coverage].filter(Boolean).length,
        0,
      ),
      relationComplete: rows.filter(
        (row) =>
          ['identity', 'temporal'].includes(row.group) &&
          row[coverage].every(Boolean),
      ).length,
    };
  };
  const baseline = count('baseline');
  const candidate = count('candidate');
  const retained = rows.every((row) =>
    row.baselineCoverage.every(
      (hit, index) => !hit || row.candidateCoverage[index] === true,
    ),
  );
  const falseSupplement = rows.filter(
    (row) =>
      ['negative', 'access'].includes(row.group) && (row.added || row.proved),
  ).length;
  const accessVerified = rows.filter(
    (row) => row.group === 'access' && row.access?.forbiddenSources > 0,
  ).length;
  return {
    baseline,
    candidate,
    retained,
    falseSupplement,
    accessVerified,
    gains: rows
      .filter((row) =>
        row.candidateCoverage.some(
          (hit, index) => hit && !row.baselineCoverage[index],
        ),
      )
      .map((row) => row.id),
    passesEvidenceGate:
      retained &&
      falseSupplement === 0 &&
      accessVerified > 0 &&
      accessVerified === rows.filter((row) => row.group === 'access').length &&
      candidate.relationComplete > baseline.relationComplete,
  };
}

async function diagnoseMiss(env, item, titles, topK, forbidden) {
  const [firstAnchor] = item.question.match(/[A-Za-z][A-Za-z0-9_.-]+/gu) ?? [];
  const probes = [
    ['wider-window', item.question, topK * 2],
    ...(firstAnchor ? [['first-explicit-anchor', firstAnchor, topK]] : []),
  ];
  const result = {};
  for (const [name, query, limit] of probes) {
    const row = await env.probe('acceptance-reader', query, limit);
    assert.ok(
      row.baseline.items.every((source) => !forbidden.has(source.documentId)),
    );
    result[name] = covered(item.proof, row.baseline.items, titles);
  }
  return result;
}

async function evaluateEndpointCases(
  env,
  fixture,
  titles,
  indexed,
  actors,
  rows,
  save,
  { capture } = {},
) {
  const forbidden = new Set(
    Object.keys(titles).filter((id) => fixture.restricted.includes(titles[id])),
  );
  for (const item of fixture.cases) {
    const row = await env.probe(
      'acceptance-reader',
      item.question,
      fixture.topK,
    );
    const before = row.baseline.items;
    const after = row.candidate.items;
    assert.ok(
      [...before, ...after].every(
        (source) => !forbidden.has(source.documentId),
      ),
    );
    assert.ok(
      row.paths
        .flatMap((entry) => entry.relations)
        .every((edge) => !forbidden.has(edge.documentId)),
      item.id,
    );
    const removed = before.filter(
      (source) =>
        !after.includes(source) &&
        !after.some((retained) => retained.chunkId === source.chunkId),
    );
    const added = after.filter(
      (source) => !before.some((old) => old.chunkId === source.chunkId),
    );
    const pairedControl = capture
      ? await reviewBalancedEndpoint(item, row, added, removed, titles, capture)
      : undefined;
    if (!pairedControl) {
      assert.ok(
        added.length <= 1 &&
          removed.length <= 1 &&
          removed.every(
            (source) => source.contextOrigin?.kind === 'parent-neighbor',
          ),
      );
    }
    for (const source of added) {
      const route = `/documents/${source.documentId}/source?${new URLSearchParams(source.sourceReference)}`;
      assert.equal(
        (await actors.reader('GET', route)).excerpt,
        source.content.slice(0, 4000),
      );
      await actors.outsider('GET', route, undefined, 403);
    }
    const summary = {
      id: item.id,
      group: item.group,
      indexedCoverage: indexed[item.id],
      baselineCoverage: covered(item.proof, before, titles),
      candidateCoverage: covered(item.proof, after, titles),
      added: added.map((source) => titles[source.documentId]),
      replacedNeighbors: removed.filter(
        (source) => source.contextOrigin?.kind === 'parent-neighbor',
      ).length,
      legacyPaths: row.paths.length,
      legacySummaries: before.filter((source) =>
        source.sources?.includes('graph'),
      ).length,
      ...(pairedControl && { control: pairedControl }),
    };
    if (item.withheldProof) {
      const control = await env.probe(
        'acceptance-outsider',
        item.question,
        fixture.topK,
      );
      summary.access = await verifyWithheld(
        item,
        control,
        titles,
        actors.reader,
        actors.outsider,
      );
    }
    rows.push(summary);
    await save();
    console.log(JSON.stringify(summary));
  }
}

module.exports = {
  loadFrozenDocuments,
  loadHoldout,
  readIndexedCoverage,
  readIndexedEvidence,
  verifyWithheld,
  summarizeHoldout,
  diagnoseMiss,
  evaluateEndpointCases,
};
