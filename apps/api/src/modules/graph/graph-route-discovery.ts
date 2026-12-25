import type { DeclaredNeighborhoodCandidate } from '../pipeline/kg/declared-neighborhood.reader';
import type { GraphSearchPath } from '../pipeline/kg/graph-index.service';
import { declaredEndpointLabel } from '../pipeline/kg/route-facts';
import type { GraphRouteLookupService } from './graph-route-lookup.service';

type ReviewedRoute = Awaited<ReturnType<GraphRouteLookupService['read']>>;

export function routeSearchPath(
  candidate: DeclaredNeighborhoodCandidate,
  result: ReviewedRoute,
  maxHops: number,
  query: string,
): GraphSearchPath | null {
  if (!result.hops.length || result.hops.length > maxHops) return null;
  const entities: GraphSearchPath['entities'] = [];
  const relations: GraphSearchPath['relations'] = [];
  const entity = (id: string, name: string) => ({
    key: `route:${id}`,
    name,
    type: '实体',
  });
  for (const [index, hop] of result.hops.entries()) {
    const from = declaredEndpointLabel(hop.quote, hop.fromId, 'from');
    const to = declaredEndpointLabel(hop.quote, hop.toId, 'to');
    if (!from || !to) return null;
    if (index === 0) entities.push(entity(hop.fromId, from));
    entities.push(entity(hop.toId, to));
    const reference = hop.support.sourceReference;
    const chunkId = `${hop.documentId}:v${reference.version}:c${reference.chunkIndex}:${reference.generation}`;
    relations.push({
      key: JSON.stringify([hop.fromId, hop.toId, result.kind, chunkId]),
      type: result.kind === 'forwards-to' ? '转发' : '归档',
      documentId: hop.documentId,
      documentVersion: reference.version,
      chunkId,
      source: { quote: hop.support.quote, reference },
    });
  }
  const seed = entities.find(({ key }) => key === `route:${candidate.seedId}`);
  return seed &&
    (candidate.seedId.includes(query) ||
      seed.name.toLowerCase().includes(query))
    ? { seed, entities, relations }
    : null;
}

function pathSignature(path: GraphSearchPath) {
  return JSON.stringify([
    path.entities.map(({ name }) => name.trim().toLowerCase()),
    path.relations.map(({ type, documentId, documentVersion }) => [
      type,
      documentId,
      documentVersion,
    ]),
  ]);
}

export function mergeGraphDiscovery(
  legacy: GraphSearchPath[],
  reviewed: GraphSearchPath[],
  limit: number,
) {
  if (!reviewed.length) return legacy;
  const groups = (paths: GraphSearchPath[]) => {
    const index = new Map<string, GraphSearchPath[]>();
    for (const path of paths) {
      const key = pathSignature(path);
      index.set(key, [...(index.get(key) ?? []), path]);
    }
    return index;
  };
  const older = groups(legacy);
  const equivalent = new Set<GraphSearchPath>();
  const verified = [...groups(reviewed)].flatMap(([signature, paths]) => {
    const same = older.get(signature);
    if (paths.length !== 1 || same?.length !== 1) return paths;
    const [previous] = same;
    const [path] = paths;
    const seedIndex = path.entities.findIndex(
      ({ key }) => key === path.seed.key,
    );
    if (seedIndex === -1) return paths;
    equivalent.add(previous);
    return [
      {
        ...path,
        entities: previous.entities,
        seed: previous.entities[seedIndex],
      },
    ];
  });
  return [...verified, ...legacy.filter((path) => !equivalent.has(path))].slice(
    0,
    limit,
  );
}
