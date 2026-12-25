import { type Driver } from 'neo4j-driver';
import { DECLARED_ROUTE_KINDS } from './route-facts';

export interface DirectedRouteEdge {
  documentId: string;
  version: number;
  generation: string;
  chunkId: string;
  quote: string;
  supportChunkId?: string | null;
  supportQuote?: string | null;
}

const resolveAliases = `UNWIND [$from, $to] AS alias
       CALL (alias) {
         MATCH (entity:RouteEntity)-[edge:KB_ROUTE]->()
         WHERE edge.fromAlias = alias AND edge.documentId IN $documentIds
           AND edge.generation IN $generations
         RETURN entity.id AS id
         UNION
         MATCH ()-[edge:KB_ROUTE]->(entity:RouteEntity)
         WHERE edge.toAlias = alias AND edge.documentId IN $documentIds
           AND edge.generation IN $generations
         RETURN entity.id AS id
       }
       WITH alias, collect(DISTINCT id) AS ids
       WHERE size(ids) = 1
       WITH collect({alias: alias, id: ids[0]}) AS resolved
       WHERE size(resolved) = 2
       WITH head([entry IN resolved WHERE entry.alias = $from | entry.id]) AS sourceId,
            head([entry IN resolved WHERE entry.alias = $to | entry.id]) AS targetId
       WHERE sourceId <> targetId`;

export async function readDirectedRoutes(
  driver: Driver,
  from: string,
  to: string,
  scope: { documentIds: string[]; generations: string[] },
  kinds: readonly string[] = DECLARED_ROUTE_KINDS,
  matchById = false,
): Promise<DirectedRouteEdge[][]> {
  const session = driver.session({ defaultAccessMode: 'READ' });
  try {
    const result = await session.run(
      `${matchById ? 'WITH $from AS sourceId, $to AS targetId' : resolveAliases}
       MATCH path=(source:RouteEntity {id: sourceId})-[:KB_ROUTE*1..3]->(target:RouteEntity {id: targetId})
       WHERE ALL(edge IN relationships(path) WHERE edge.documentId IN $documentIds
         AND edge.generation IN $generations AND edge.kind IN $kinds)
         ${
           matchById
             ? ''
             : `AND head(relationships(path)).fromAlias = $from
         AND last(relationships(path)).toAlias = $to`
         }
         AND ALL(node IN nodes(path) WHERE single(other IN nodes(path) WHERE other = node))
       RETURN [edge IN relationships(path) | {
         documentId: edge.documentId, version: toFloat(edge.version), generation: edge.generation,
         chunkId: edge.chunkId, quote: edge.quote${matchById ? ', supportChunkId: edge.supportChunkId, supportQuote: edge.supportQuote' : ''}
       }] AS edges
       ${
         matchById
           ? 'LIMIT 2'
           : `ORDER BY length(path), [edge IN relationships(path) | edge.chunkId + edge.quote]
       LIMIT 4`
       }`,
      { from, to, ...scope, kinds },
      { timeout: 1200 },
    );
    return result.records.map((record) => record.get('edges'));
  } finally {
    await session.close();
  }
}
