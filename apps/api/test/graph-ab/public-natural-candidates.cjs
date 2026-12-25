const rules = [
  [
    'deployment',
    'rolls-out',
    'replicaset',
    /\bupdating the podtemplatespec of the deployment\. a new replicaset is created, and the deployment gradually scales it up\b/iu,
  ],
  [
    'replicaset',
    'owns-through-ownerreferences',
    'pod',
    /^a replicaset is linked to its pods via the pods' metadata\.ownerreferences field, which specifies what resource the current object is owned by\./iu,
  ],
  [
    'ingress',
    'routes-http-to',
    'service',
    /^ingress exposes http and https routes from outside the cluster to services within the cluster\./iu,
  ],
  [
    'service',
    'controller-updates-endpoints-for-selected',
    'pod',
    /^the controller for that service continuously scans for pods that match its selector, and then makes any necessary updates to the set of endpointslices for the service\./iu,
  ],
  [
    'service',
    'has-virtual-service-address',
    'clusterip',
    /^kubernetes assigns this service an ip address \(the _?cluster ip_?\), that is used by the virtual ip address mechanism\./iu,
  ],
  [
    'service',
    'dns-address-for-normal-service',
    'clusterip',
    /^"normal" \(not headless\) services are assigned dns a and\/or aaaa records, .*? this resolves to the cluster ip of the service\./iu,
  ],
  [
    'clusterip',
    'kube-proxy-forwards-to-endpoint',
    'pod',
    /\bfor each service, kube-proxy calls appropriate apis \(depending on the kube-proxy mode\) to configure the node to capture traffic to the service's clusterip and port, and redirect that traffic to one of the service's endpoints \(usually a pod\b/iu,
  ],
];

function ordinaryProse(text) {
  return text
    .replace(/\{\{<\s*link\s+text="([^"\n]+)"[^>\n]*>\}\}/gu, '$1')
    .replace(/\[([^\]\n]+)\]\(\/[^)]*\)/gu, '$1')
    .replace(/[`*]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function scanPublicFacts(pages, markdownBlocks) {
  const facts = [];
  const seen = new Set();
  for (const { chunks } of pages) {
    for (const chunk of chunks) {
      for (const block of markdownBlocks(chunk.content)) {
        if (!['paragraph', 'list'].includes(block.kind)) continue;
        if (/<!--|-->|^\s{0,3}>|^(?: {4}|\t)/mu.test(block.text)) continue;
        if (
          block.headingPath.some((heading) =>
            /\b(?:examples?|historical|deprecated|troubleshooting)\b/iu.test(
              heading,
            ),
          )
        )
          continue;
        const prose = ordinaryProse(block.text);
        for (const [from, kind, to, pattern] of rules) {
          const match = pattern.exec(prose);
          if (!match) continue;
          const key = JSON.stringify([chunk.title, from, kind, to, match[0]]);
          if (seen.has(key)) continue;
          seen.add(key);
          facts.push({ from, kind, to, excerpt: block.text, source: chunk });
        }
      }
    }
  }
  return facts;
}

function flowIntent(question, endpoints) {
  if (!endpoints || endpoints[1] !== 'pod') return null;
  if (/无头|\bheadless\b|\bExternalName\b/iu.test(question)) return null;
  const [start] = endpoints;
  if (
    start === 'deployment' &&
    /滚动更新|\brollout\b/iu.test(question) &&
    /所有者|\bowner\b/iu.test(question)
  )
    return { kinds: ['rolls-out', 'owns-through-ownerreferences'] };
  if (start === 'ingress' && /后端列表|\bEndpointSlices?\b/iu.test(question))
    return {
      kinds: [
        'routes-http-to',
        'has-virtual-service-address',
        'kube-proxy-forwards-to-endpoint',
      ],
      discovery: true,
    };
  if (start === 'service' && /解析服务名|\bDNS\b/iu.test(question))
    return {
      kinds: [
        'dns-address-for-normal-service',
        'kube-proxy-forwards-to-endpoint',
      ],
    };
  return null;
}

function graphEvidence(question, endpoints, facts) {
  const intent = flowIntent(question, endpoints);
  if (!intent) return [];
  const [start, end] = endpoints;
  const paths = [];
  function visit(node, path) {
    if (paths.length > 1) return;
    if (path.length === intent.kinds.length) {
      if (node === end) paths.push(path);
      return;
    }
    for (const fact of facts) {
      if (fact.from !== node || fact.kind !== intent.kinds[path.length])
        continue;
      visit(fact.to, [...path, fact]);
    }
  }
  visit(start, []);
  if (paths.length !== 1) return [];
  const proof = paths[0];
  if (!intent.discovery) return proof;
  const discovery = facts.filter(
    (fact) =>
      fact.from === proof[0].to &&
      fact.to === end &&
      fact.kind === 'controller-updates-endpoints-for-selected',
  );
  return discovery.length === 1
    ? [proof[0], discovery[0], ...proof.slice(1)]
    : [];
}

module.exports = { graphEvidence, scanPublicFacts };
