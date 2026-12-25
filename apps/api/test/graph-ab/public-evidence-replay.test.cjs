const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  graphEvidence,
  scanPublicFacts,
} = require('./public-natural-candidates.cjs');
const { linkedCandidates } = require('./public-link-candidates.cjs');
const {
  compareEvidence,
  replaceEvidence,
} = require('./public-evidence-replay.cjs');

const chunk = (title, chunkIndex, content, headingPath = []) => ({
  title,
  chunkIndex,
  content,
  headingPath,
});
const markdown = (text) => [{ text, kind: 'paragraph', headingPath: [] }];
const fact = (from, kind, to) => ({ from, kind, to });
const source = chunk('start', 1, 'Original source');
const dnsQuestion = '普通 Service 到 Pod，客户端如何解析服务名？';
const ingressQuestion = 'Ingress 到 Pod，谁更新后端列表？';

test('Ingress requires the virtual address and the discovery proof, not the DNS proof', () => {
  const ingress = fact('ingress', 'routes-http-to', 'service');
  const discovery = fact(
    'service',
    'controller-updates-endpoints-for-selected',
    'pod',
  );
  const virtualAddress = fact(
    'service',
    'has-virtual-service-address',
    'clusterip',
  );
  const dns = fact('service', 'dns-address-for-normal-service', 'clusterip');
  const forwarding = fact(
    'clusterip',
    'kube-proxy-forwards-to-endpoint',
    'pod',
  );
  const facts = [ingress, discovery, dns, forwarding];
  assert.deepEqual(
    graphEvidence(ingressQuestion, ['ingress', 'pod'], facts),
    [],
  );
  assert.deepEqual(
    graphEvidence(
      ingressQuestion,
      ['ingress', 'pod'],
      [...facts, virtualAddress],
    ),
    [ingress, discovery, virtualAddress, forwarding],
  );
  assert.deepEqual(
    graphEvidence(
      ingressQuestion,
      ['ingress', 'pod'],
      [ingress, virtualAddress, forwarding],
    ),
    [],
  );
  assert.deepEqual(
    graphEvidence(dnsQuestion, ['service', 'pod'], [...facts, virtualAddress]),
    [dns, forwarding],
  );
  assert.deepEqual(graphEvidence(dnsQuestion, ['pod', 'service'], facts), []);
  assert.deepEqual(
    graphEvidence(`无头 ${dnsQuestion}`, ['service', 'pod'], facts),
    [],
  );
  assert.deepEqual(
    graphEvidence(dnsQuestion, ['service', 'pod'], [...facts, { ...dns }]),
    [],
  );
});

test('recognizes explicit source prose, not a link or a fenced example', () => {
  const prose =
    "A ReplicaSet is linked to its Pods via the Pods' [metadata.ownerReferences](/docs/internal/) field, which specifies what resource the current object is owned by.";
  const candidate = chunk('replica', 4, prose);
  const pages = [{ chunks: [candidate] }];
  assert.deepEqual(scanPublicFacts(pages, markdown), [
    {
      from: 'replicaset',
      kind: 'owns-through-ownerreferences',
      to: 'pod',
      excerpt: prose,
      source: candidate,
    },
  ]);
  assert.deepEqual(
    scanPublicFacts(pages, (text) => [{ text, kind: 'code', headingPath: [] }]),
    [],
  );
  assert.deepEqual(
    scanPublicFacts(pages, (text) => [
      { text, kind: 'paragraph', headingPath: ['Examples'] },
    ]),
    [],
  );
  assert.deepEqual(
    scanPublicFacts(
      [
        {
          chunks: [
            chunk('link', 1, '[metadata.ownerReferences](/docs/internal/)'),
          ],
        },
      ],
      markdown,
    ),
    [],
  );
});

test('follows only available cross-page links and respects exact section anchors', () => {
  const input = chunk(
    'start',
    1,
    '[Private](/docs/private/) [External](https://example.com/docs/allowed/) `[Inline](/docs/other/)` {{< link url="/docs/allowed/#proof" >}}',
  );
  const target = chunk('allowed', 2, 'Proof.', ['Evidence {#proof}']);
  const pages = [
    {
      title: 'allowed',
      url: '/docs/allowed/',
      chunks: [chunk('allowed', 1, 'intro', ['Intro']), target],
    },
    {
      title: 'other',
      url: '/docs/other/',
      chunks: [chunk('other', 1, 'other')],
    },
  ];
  assert.deepEqual(linkedCandidates('Proof', [input], pages, markdown), [
    {
      ...target,
      via: { title: 'start', chunkIndex: 1, link: '/docs/allowed/#proof' },
    },
  ]);
  assert.deepEqual(
    linkedCandidates('Proof', [input], pages, (text) => [
      { text, kind: 'code' },
    ]),
    [],
  );
});

test('replacement is atomic, keeps the leading half and respects slots and prompt limit', () => {
  const tail = chunk('tail', 1, 'Tail.');
  const found = chunk('linked', 1, 'Proof.');
  const baseline = [source, tail];
  assert.deepEqual(
    replaceEvidence('question', baseline, [found, found, source], () => true),
    [source, found],
  );
  assert.equal(
    replaceEvidence('question', baseline, [found], () => false),
    baseline,
  );
  assert.equal(
    replaceEvidence(
      'question',
      baseline,
      [found, chunk('second', 1, 'Proof.')],
      () => true,
    ),
    baseline,
  );
});

test('preserves a legacy graph summary even at the end of the window', () => {
  const summary = { ...chunk('legacy', 1, 'summary'), sources: ['graph'] };
  const tail = chunk('tail', 1, 'Tail.');
  const found = chunk('linked', 1, 'Proof.');
  const before = [source, { ...source, chunkIndex: 2 }, tail, summary];
  assert.deepEqual(
    replaceEvidence('question', before, [found], () => true),
    [source, before[1], summary, found],
  );
});

test('fails closed when an old window cannot be verified against the same chunk bytes', () => {
  const replay = {
    cases: [{ id: 'row', group: 'identity' }],
    windows: [{ id: 'row', baseline: [{ ...source, content: 'changed' }] }],
    pages: [{ title: 'start', chunks: [source] }],
    markdownBlocks: markdown,
  };
  assert.throws(() => compareEvidence(replay), /frozen chunk mismatch/u);
});

test('scores fixed quotes only after selection and leaves omitted pages unavailable', () => {
  const first = chunk(
    'start',
    1,
    'Current proof. [Visible](/docs/target/) [Withheld](/docs/private/)',
  );
  const tail = chunk('start', 2, 'No proof here.');
  const found = chunk('target', 1, 'Target proof.');
  const replay = {
    cases: [
      {
        id: 'row',
        group: 'identity',
        question: 'proof?',
        proof: [
          ['start', 'Current proof.'],
          ['target', 'Target proof.'],
          ['private', 'Withheld'],
        ],
      },
    ],
    windows: [
      { id: 'row', baseline: [first, tail], expected: [true, false, false] },
    ],
    pages: [
      { title: 'start', url: '/docs/start/', chunks: [first, tail] },
      { title: 'target', url: '/docs/target/', chunks: [found] },
    ],
    markdownBlocks: markdown,
    routeEndpoints: () => null,
    fits: () => true,
  };
  const {
    rows: [row],
  } = compareEvidence(replay);
  assert.deepEqual(row.linkCoverage, [true, true, false]);
  assert.deepEqual(row.graphCoverage, row.baselineCoverage);
  assert.deepEqual(row.linkAdded, ['target:1']);
  replay.windows[0].expected[1] = true;
  assert.throws(() => compareEvidence(replay), /persisted score mismatch/u);
});
