import type { PublishedDocumentVersion } from '../authorization/document-version-scope';
import type { DocumentQueryService } from '../documents/document-query.service';
import type { VectorIndexService } from '../pipeline/vector-index/vector-index.service';

type Documents = Awaited<
  ReturnType<DocumentQueryService['findPublishedByIds']>
>;
type Chunk = Awaited<ReturnType<VectorIndexService['sourceEvidence']>>;

function readOnce<Value>(
  reads: Map<string, Promise<Value>>,
  parts: readonly (string | number)[],
  read: () => Promise<Value>,
) {
  const key = JSON.stringify(parts);
  const existing = reads.get(key);
  if (existing) return existing;
  const pending = read();
  reads.set(key, pending);
  return pending;
}

export class DiscoveryRouteProofReads {
  private readonly documents = new Map<string, Promise<Documents>>();
  private readonly heads = new Map<string, Promise<string[]>>();
  private readonly chunks = new Map<string, Promise<Chunk>>();
  private activeKg?: Promise<string[]>;

  constructor(readonly scope: PublishedDocumentVersion[]) {}

  kgGenerations(read: () => Promise<string[]>) {
    return (this.activeKg ??= read());
  }

  document(id: string, version: number, read: () => Promise<Documents>) {
    return readOnce(this.documents, [id, version], read);
  }

  ragHead(id: string, version: number, read: () => Promise<string[]>) {
    return readOnce(this.heads, [id, version], read);
  }

  chunk(
    id: string,
    version: number,
    generation: string,
    index: number,
    read: () => Promise<Chunk>,
  ) {
    return readOnce(this.chunks, [id, version, generation, index], read);
  }
}
