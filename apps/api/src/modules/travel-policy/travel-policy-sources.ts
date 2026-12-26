import { Injectable } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import type { AuthUser } from '../auth/auth.types';
import { DocumentAccessService } from '../authorization/document-access.service';
import {
  Document,
  DocumentStatus,
} from '../documents/entities/document.entity';
import type { SourceReference } from '../rag/source-reference';
import type { TravelPolicyEvidence } from './travel-policy-rules';

type BoundSource = SourceReference & { documentId: string };

const key = ({
  documentId,
  version,
  generation,
}: Omit<BoundSource, 'contentId' | 'chunkIndex'>) =>
  `${documentId}:${version}:${generation}`;

@Injectable()
export class TravelPolicySources {
  constructor(private readonly access: DocumentAccessService) {}

  async current<T extends BoundSource>(
    manager: EntityManager,
    sources: T[],
    actor: AuthUser,
  ) {
    if (sources.length === 0) return [];
    const docs = await manager.find(Document, {
      where: {
        id: In([...new Set(sources.map(({ documentId }) => documentId))]),
      },
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_read' },
    });
    const readable = new Map(
      docs
        .filter(
          (doc) =>
            doc.status === DocumentStatus.PUBLISHED &&
            this.access.canView(doc, actor),
        )
        .map((doc) => [doc.id, doc]),
    );
    const candidates = sources.filter(({ documentId, version, contentId }) => {
      const doc = readable.get(documentId);
      return doc?.version === version && doc.contentId === contentId;
    });
    if (candidates.length === 0) return [];
    const heads = await manager.query<
      Omit<BoundSource, 'contentId' | 'chunkIndex'>[]
    >(
      `SELECT document_id AS "documentId", version, generation FROM kh_index_head
       WHERE pipeline='rag' AND NOT deleted AND document_id = ANY($1::uuid[])
       ORDER BY document_id FOR SHARE`,
      [candidates.map(({ documentId }) => documentId)],
    );
    const active = new Set(heads.map(key));
    return candidates
      .filter((item) => active.has(key(item)))
      .map((row) => ({ row, title: readable.get(row.documentId)!.title }));
  }
}

export function toTravelEvidence(
  row: BoundSource &
    Pick<TravelPolicyEvidence, 'quote' | 'startsOn' | 'endsBefore'>,
  title: string,
): TravelPolicyEvidence {
  const {
    documentId,
    version,
    contentId,
    generation,
    chunkIndex,
    quote,
    startsOn,
    endsBefore,
  } = row;
  return {
    documentId,
    title,
    quote,
    startsOn,
    endsBefore,
    reference: { version, contentId, generation, chunkIndex },
  };
}
