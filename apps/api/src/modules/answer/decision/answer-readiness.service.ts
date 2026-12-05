import { Injectable } from '@nestjs/common';
import { DocumentQueryService } from '../../documents/document-query.service';
import { IndexGenerationStore } from '../../indexing/index-generation.store';
import { AuthUser } from '../../auth/auth.types';
import { checkAnswerDeadline } from '../answer-execution';

// Only explicit title references establish relevance. No guessing from a global backlog.
@Injectable()
export class AnswerReadinessService {
  constructor(
    private readonly documents: DocumentQueryService,
    private readonly generations: IndexGenerationStore,
  ) {}
  async pending(question: string, user?: AuthUser): Promise<boolean> {
    if (!user) return false;
    const tokens = [
      ...new Set(question.match(/[\p{L}\p{N}]{2,}/gu) ?? []),
    ].slice(0, 4);
    for (const token of tokens) {
      checkAnswerDeadline();
      // Bounded paging. Long natural questions are matched by an explicit quoted title below.
      const quoted = question.match(
        /[《“「]([^》”」]{2,80})[》”」]/u,
      )?.[1];
      const result = await this.documents.findAll(
        { keyword: quoted ?? token, page: 1, pageSize: 20 },
        user,
      );
      for (const doc of result.items) {
        if (doc.title.length < 2 || !question.includes(doc.title))
          continue;
        if (doc.parseStatus === 'PENDING') return true;
        if (doc.status !== 'PUBLISHED') return true;
        const active = await this.generations.active(
          'rag',
          [doc.id],
          [{ documentId: doc.id, version: doc.version }],
        );
        if (!active.length) return true;
      }
      if (quoted) break;
    }
    return false;
  }
}
