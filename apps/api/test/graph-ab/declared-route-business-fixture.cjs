const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const { digest } = require('./public-independent-fixture.cjs');
const { withDeclaration } = require('./declared-route-sources.cjs');
const { validateFlows } = require('./declared-route-pilot.cjs');

const schema = 'graph-declared-route-business-v1';
const maxBytes = 64 * 1024;
const validId = /^[a-z][a-z0-9-]{1,47}$/u;
const validHash = /^[a-f0-9]{64}$/u;
const boundedText = (value, max) =>
  typeof value === 'string' && value.trim() && value.length <= max;

async function readLocalFile(root, filename, limit) {
  assert.ok(
    typeof filename === 'string' &&
      !path.isAbsolute(filename) &&
      !filename
        .split('/')
        .some((part) => !part || part === '..' || part === '.') &&
      !filename.includes('\\'),
    'Expected a local relative file',
  );
  const resolved = await fs.realpath(path.join(root, filename));
  assert.ok(
    resolved.startsWith(root + path.sep),
    'Source outside the private directory',
  );
  const stat = await fs.stat(resolved);
  assert.ok(
    stat.isFile() && stat.size > 0 && stat.size <= limit,
    'Unsupported source size',
  );
  const bytes = await fs.readFile(resolved);
  assert.ok(
    bytes.length > 0 && bytes.length <= limit,
    'Unsupported source size',
  );
  return bytes;
}

async function loadBusiness(input) {
  const manifest = await fs.realpath(input);
  const root = path.dirname(manifest);
  const bytes = await readLocalFile(root, path.basename(manifest), maxBytes);
  const data = JSON.parse(bytes);
  assert.equal(data.schema, schema);
  assert.equal(
    data.approvedForLocalEvaluation,
    true,
    'Local evaluation approval is required',
  );
  assert.ok(
    ['approved-business', 'synthetic'].includes(data.sampleType),
    'Expected a declared sample type',
  );
  assert.equal(data.topK, 3);
  assert.ok(
    Array.isArray(data.flows) &&
      data.flows.length >= 2 &&
      data.flows.length <= 8,
    'Expected 2 to 8 workflows',
  );
  assert.ok(
    data.documents &&
      typeof data.documents === 'object' &&
      !Array.isArray(data.documents),
    'Expected documents indexed by ID',
  );
  const entries = Object.entries(data.documents ?? {});
  assert.ok(
    entries.length >= 4 && entries.length <= 24,
    'Expected 4 to 24 documents',
  );
  const { routeFacts } = load('pipeline/kg/route-facts.js');
  const facts = {};
  const clean = {};
  const marked = {};
  const markup = {};
  const hashes = new Set();
  for (const [id, item] of entries) {
    assert.ok(
      validId.test(id) &&
        validHash.test(item?.sha256) &&
        typeof item.file === 'string' &&
        item.file.endsWith('.md'),
      'Invalid document metadata',
    );
    const raw = await readLocalFile(root, item.file, maxBytes);
    assert.equal(digest(raw), item.sha256, 'Source digest changed');
    assert.ok(!hashes.has(item.sha256), 'Duplicate document content');
    hashes.add(item.sha256);
    const body = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    assert.ok(
      !/Route(?:-Support)?:/u.test(body),
      'Clean documents must not contain path annotations',
    );
    clean[id] = body;
    marked[id] = body;
    if (item.excerpt === undefined && item.declaration === undefined) continue;
    assert.ok(
      boundedText(item.excerpt, 320) &&
        item.excerpt.length >= 12 &&
        !/[\r\n]/u.test(item.excerpt) &&
        !/Route(?:-Support)?:/u.test(item.excerpt),
      'Invalid reviewed excerpt',
    );
    assert.ok(
      boundedText(item.declaration, 320),
      'Invalid reviewed declaration',
    );
    const [fact, extra] = routeFacts(item.declaration);
    assert.ok(
      fact && !extra && fact.quote === item.declaration,
      'Invalid reviewed declaration',
    );
    facts[id] = fact;
    markup[id] = { excerpt: item.excerpt, declaration: item.declaration };
    marked[id] = withDeclaration(body, item.excerpt, item.declaration);
  }
  const questions = new Set();
  const namespaces = new Set();
  for (const flow of data.flows) {
    assert.ok(
      validId.test(flow?.id) &&
        boundedText(flow.question, 720) &&
        boundedText(flow.textQualifier, 250) &&
        Array.isArray(flow.documents) &&
        flow.request &&
        ['forwards-to', 'archives-to'].includes(flow.request.kind),
      'Invalid workflow',
    );
    const question = flow.question.trim();
    assert.ok(!questions.has(question), 'Duplicate question');
    questions.add(question);
    assert.ok(
      typeof flow.request.fromId === 'string' &&
        typeof flow.request.toId === 'string',
      'Invalid workflow endpoints',
    );
    assert.ok(
      (data.sampleType === 'synthetic' && flow.graphQuery === undefined) ||
        (boundedText(flow.graphQuery, 81) && !/[\r\n]/u.test(flow.graphQuery)),
      'Expected one frozen graph search term per workflow',
    );
    const namespace = flow.request.fromId.split('.')[0];
    assert.ok(
      !namespaces.has(namespace),
      'Workflows must use distinct namespaces',
    );
    namespaces.add(namespace);
    const nodes = [flow.request.fromId];
    for (const documentId of flow.documents) {
      assert.ok(
        typeof documentId === 'string' && Object.hasOwn(facts, documentId),
        'Expected a reviewed document ID',
      );
      nodes.push(facts[documentId].toId);
    }
    assert.ok(
      nodes.every(
        (id) =>
          id.split('.')[0] === namespace && id !== `${namespace}.pilot-missing`,
      ),
      'Workflow nodes must share a namespace and avoid the control endpoint',
    );
    assert.equal(
      new Set(nodes).size,
      nodes.length,
      'Workflow must not revisit a node',
    );
  }
  validateFlows(data.flows, facts);
  assert.equal(
    data.flows.flatMap(({ documents }) => documents).length,
    Object.keys(facts).length,
    'Every reviewed annotation must belong to a planned workflow',
  );
  return {
    schema,
    sampleType: data.sampleType,
    topK: data.topK,
    flows: data.flows.map((flow) => ({
      ...flow,
      graphQuery: flow.graphQuery?.trim() ?? facts[flow.documents[0]].fromAlias,
    })),
    markdown: true,
    restricted: [],
    clean,
    marked,
    markup,
    manifestSha256: digest(bytes),
  };
}

module.exports = { loadBusiness };
