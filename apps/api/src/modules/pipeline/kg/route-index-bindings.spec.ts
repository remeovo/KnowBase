import { expect, it } from 'vitest';
import { routeIndexBindings } from './route-index-bindings';

const declaration = 'Route: [ops.inbox|Inbox] -forwards-to-> [ops.queue|Queue]';
const proof = 'Inbox forwards incoming requests to Queue.';
const marker = `${declaration}\nRoute-Support: ${proof}`;

function chunk(
  content: string,
  chunkIndex: number,
  documentId = 'doc',
  version = 2,
) {
  return {
    id: `${documentId}:v${version}:c${chunkIndex}:kg`,
    documentId,
    version,
    chunkIndex,
    content,
  };
}

it('binds the separately located, verbatim prose to the index generation', () => {
  const body = chunk(proof.replace(' incoming', '\n incoming'), 0);
  const route = chunk(marker, 1);
  expect(routeIndexBindings([body, route])).toEqual([
    expect.objectContaining({
      quote: declaration,
      chunkId: route.id,
      supportQuote: proof,
      supportChunkId: body.id,
    }),
  ]);
  expect(routeIndexBindings([chunk(`${proof}\n\n${marker}`, 0)])).toEqual([
    expect.objectContaining({ supportChunkId: body.id }),
  ]);
});

it.each(
  [
    [],
    [chunk(`\`\`\`\n${proof}\n\`\`\``, 0)],
    [chunk(`> ${proof}`, 0)],
    [chunk(`<!--\n${proof}\n-->`, 0)],
    [chunk(`<!--\n\n${proof}\n\n-->`, 0)],
    [chunk(`Route-Support: ${proof}`, 0)],
    [chunk(proof, 0, 'different-doc')],
    [chunk(proof, 0, 'doc', 1)],
    [chunk(proof, 4)],
    [chunk(proof, 0), chunk(proof, 2)],
    [chunk(`${proof} ${proof}`, 0)],
  ].map((candidateChunks) => ({ candidateChunks })),
)('does not index unproven annotations %#', ({ candidateChunks }) => {
  expect(routeIndexBindings([...candidateChunks, chunk(marker, 1)])).toEqual(
    [],
  );
});

it('preserves unannotated edges for legacy alias lookup without claiming support', () => {
  expect(routeIndexBindings([chunk(declaration, 0)])).toEqual([
    expect.objectContaining({
      quote: declaration,
      supportQuote: null,
      supportChunkId: null,
    }),
  ]);
});
