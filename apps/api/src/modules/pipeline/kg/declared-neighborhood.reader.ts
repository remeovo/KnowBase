import type { Driver } from 'neo4j-driver';
import { DECLARED_ROUTE_KINDS, type DeclaredRouteKind } from './route-facts';

export interface DeclaredNeighborhoodCandidate {
  fromId: string;
  toId: string;
  kind: DeclaredRouteKind;
  seedId: string;
}

const candidateLimit = 6;
const crossingEndpointLimit = 24;
const simpleMembers =
  'ALL(node IN members WHERE single(other IN members WHERE other = node))';

const segment = (edge: string, min: number, max: number) =>
  `(()-[${edge}:KB_ROUTE WHERE ${edge}.documentId IN $documentIds
      AND ${edge}.generation IN $generations AND ${edge}.kind = kind
      AND ${edge}.supportChunkId IS NOT NULL]->()){${min},${max}}`;

type Direction = 'incoming' | 'outgoing';

function patternFor(side: Direction, hops: number) {
  const steps = segment('edge', 1, hops);
  return side === 'incoming'
    ? `(endpoint:RouteEntity)${steps}(seed)`
    : `(seed)${steps}(endpoint:RouteEntity)`;
}

function singleHop(side: Direction) {
  const from = side === 'incoming' ? 'endpoint' : 'seed';
  const to = side === 'incoming' ? 'seed' : 'endpoint';
  return `MATCH path=${patternFor(side, 1)}
    WITH ${from}, ${to}, length(path) AS length, nodes(path) AS members
    WHERE ${simpleMembers}
    RETURN ${from}.id AS fromId, ${to}.id AS toId, min(length) AS hops`;
}

function readSide(side: Direction, hops: number) {
  const endpoints =
    hops === 3
      ? 'WITH id, depth, collect(DISTINCT CASE WHEN depth = 2 THEN members[1].id END)[0..2] AS middle'
      : 'WITH DISTINCT id, depth, [] AS middle';
  return `CALL (seed, kind) {
    MATCH path=${patternFor(side, hops)}
    WITH endpoint.id AS id, length(path) AS depth, nodes(path) AS members
    WHERE ${simpleMembers}
    ${endpoints}
    ORDER BY depth, id
    WITH depth, collect({id: id, middle: middle}) AS endpoints
    RETURN collect({depth: depth, endpoints: endpoints}) AS ${side}
  }`;
}

function crossingSeed(hops: number) {
  return `UNION ALL
    UNWIND [side IN incoming WHERE side.depth < ${hops}] AS start
    UNWIND [side IN outgoing WHERE side.depth < ${hops}] AS finish
    WITH start, finish WHERE start.depth + finish.depth <= ${hops}
    UNWIND start.endpoints[0..${crossingEndpointLimit}] AS source
    UNWIND finish.endpoints[0..${crossingEndpointLimit}] AS target
    WITH start, finish, source, target
    WHERE source.id <> target.id
      AND (start.depth = 1 OR ANY(node IN source.middle WHERE node <> target.id))
      AND (finish.depth = 1 OR ANY(node IN target.middle WHERE node <> source.id))
    RETURN source.id AS fromId, target.id AS toId, start.depth + finish.depth AS hops`;
}

function seedPaths(hops: number) {
  if (hops === 1)
    return `${singleHop('outgoing')} UNION ALL ${singleHop('incoming')}`;
  return `${readSide('incoming', hops)}
    ${readSide('outgoing', hops)}
    CALL (seed, incoming, outgoing) {
      UNWIND outgoing AS side
      UNWIND side.endpoints AS endpoint
      RETURN seed.id AS fromId, endpoint.id AS toId, side.depth AS hops
      UNION ALL
      UNWIND incoming AS side
      UNWIND side.endpoints AS endpoint
      RETURN endpoint.id AS fromId, seed.id AS toId, side.depth AS hops
      ${crossingSeed(hops)}
    }
    RETURN fromId, toId, hops`;
}

function eligibleAnchor() {
  return `anchor.documentId IN $documentIds AND anchor.generation IN $generations
      AND anchor.kind IN $kinds AND anchor.supportChunkId IS NOT NULL`;
}

function aliasSeeds(side: Direction) {
  const { pattern, alias } =
    side === 'outgoing'
      ? {
          pattern: '(seed:RouteEntity)-[anchor:KB_ROUTE]->(:RouteEntity)',
          alias: 'anchor.fromAlias',
        }
      : {
          pattern: '(:RouteEntity)-[anchor:KB_ROUTE]->(seed:RouteEntity)',
          alias: 'anchor.toAlias',
        };
  return `MATCH ${pattern}
    WHERE ${alias} CONTAINS $query AND ${eligibleAnchor()}
    RETURN DISTINCT seed, CASE WHEN ${alias} = $query THEN 0 ELSE 1 END AS rank`;
}

function matchingSeeds() {
  return `CALL () {
    MATCH (seed:RouteEntity)
    WHERE seed.id CONTAINS $query AND EXISTS {
      MATCH (seed)-[anchor:KB_ROUTE]-(:RouteEntity)
      WHERE ${eligibleAnchor()}
    }
    RETURN seed, CASE WHEN seed.id = $query THEN 0 ELSE 1 END AS rank
    UNION ALL
    ${aliasSeeds('outgoing')}
    UNION ALL
    ${aliasSeeds('incoming')}
  }
  WITH seed, min(rank) AS matchRank
  ORDER BY matchRank, seed.id LIMIT 4`;
}

function neighborhoodQuery(hops: number) {
  return `${matchingSeeds()}
       UNWIND $kinds AS kind
       CALL (seed, kind) {
         ${seedPaths(hops)}
       }
       WITH fromId, toId, kind, seed.id AS seedId, matchRank, min(hops) AS hops
       ORDER BY matchRank, hops, fromId, toId, kind, seedId
       WITH fromId, toId, kind, head(collect(seedId)) AS seedId, min(matchRank) AS rank, min(hops) AS hops
       ORDER BY rank, hops, fromId, toId, kind
       WITH rank, hops, collect({fromId: fromId, toId: toId, kind: kind, seedId: seedId})[0..${candidateLimit}] AS bucket
       UNWIND range(0, size(bucket) - 1) AS position
       WITH rank, hops, position, bucket[position] AS candidate
       ORDER BY rank, CASE WHEN position = 0 THEN 0 ELSE 1 END, hops, position LIMIT ${candidateLimit}
       RETURN candidate.fromId AS fromId, candidate.toId AS toId, candidate.kind AS kind, candidate.seedId AS seedId
       ORDER BY rank, hops, fromId, toId, kind`;
}

export async function warmDeclaredNeighborhood(
  driver: Driver,
  deadline: number,
): Promise<void> {
  const session = driver.session({ defaultAccessMode: 'READ' });
  try {
    for (const hops of [2, 3, 1]) {
      const timeout = Math.floor(deadline - performance.now());
      if (timeout < 1) return;
      await session.run(
        `EXPLAIN ${neighborhoodQuery(hops)}`,
        {
          query: 'knowbase-plan-warmup',
          documentIds: ['knowbase-plan-warmup'],
          generations: ['knowbase-plan-warmup'],
          kinds: DECLARED_ROUTE_KINDS,
        },
        { timeout },
      );
    }
  } finally {
    await session.close();
  }
}

export async function readDeclaredNeighborhood(
  driver: Driver,
  query: string,
  maxHops: number,
  scope: { documentIds: string[]; generations: string[] },
  timeoutMs = 900,
): Promise<DeclaredNeighborhoodCandidate[]> {
  const hops = Math.min(Math.max(Math.trunc(maxHops) || 1, 1), 3);
  const session = driver.session({ defaultAccessMode: 'READ' });
  try {
    const result = await session.run(
      neighborhoodQuery(hops),
      { ...scope, query, kinds: DECLARED_ROUTE_KINDS },
      { timeout: timeoutMs },
    );
    return result.records.map((record) => ({
      fromId: record.get('fromId'),
      toId: record.get('toId'),
      kind: record.get('kind'),
      seedId: record.get('seedId'),
    }));
  } finally {
    await session.close();
  }
}
