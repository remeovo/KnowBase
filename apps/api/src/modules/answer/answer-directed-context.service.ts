import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthUser } from '../auth/auth.types';
import type { HybridSearchItem } from '../search/hybrid-search.service';
import { DirectedRouteEvidenceService } from '../graph/directed-route-evidence.service';
import { AnswerContextService } from './answer-context.service';
import {
  checkAnswerDeadline,
  currentAnswerExecution,
} from './answer-execution';

const DIRECTED_ROUTE_TIMEOUT_MS = 2000;

@Injectable()
export class AnswerDirectedContextService {
  private readonly logger = new Logger(AnswerDirectedContextService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly routes: DirectedRouteEvidenceService,
    private readonly context: AnswerContextService,
  ) {}

  async supplement<T extends ReturnType<AnswerContextService['build']>>(
    question: string,
    base: T,
    user?: AuthUser,
  ): Promise<T> {
    if (!user || this.config.get('RAG_DIRECTED_ROUTE_EVIDENCE') !== 'true')
      return base;
    try {
      checkAnswerDeadline();
      const bundle = await this.readWithBudget(question, user);
      checkAnswerDeadline();
      const present = new Map(
        base.items.map((item) => [item.chunkId, item.content]),
      );
      if (
        bundle.some(
          (item) =>
            present.has(item.chunkId) &&
            present.get(item.chunkId) !== item.content,
        )
      )
        return base;
      const byChunk = new Map<string, HybridSearchItem>();
      for (const item of bundle) {
        if (!item.chunkId) return base;
        const previous = byChunk.get(item.chunkId);
        byChunk.set(
          item.chunkId,
          previous
            ? {
                ...item,
                directedRouteQuotes: [
                  ...new Set([
                    ...(previous.directedRouteQuotes ?? []),
                    ...(item.directedRouteQuotes ?? []),
                  ]),
                ],
              }
            : item,
        );
      }
      const additions = [...byChunk.values()].filter(
        (item) => !present.has(item.chunkId),
      );
      if (!additions.length) return base;
      const annotated = {
        ...base,
        items: base.items.map((item) => {
          const evidence = byChunk.get(item.chunkId ?? '');
          return evidence
            ? {
                ...item,
                directedRouteQuotes: evidence.directedRouteQuotes,
                sourceRevisions: evidence.sourceRevisions,
                sourceIndexRevisions: evidence.sourceIndexRevisions,
              }
            : item;
        }),
      };
      const selected = this.context.supplement(question, annotated, additions);
      if (selected.items.length !== base.items.length + additions.length)
        return base;
      return { ...base, ...selected };
    } catch {
      checkAnswerDeadline();
      this.logger.warn(
        'Directed route evidence unavailable; retaining baseline context',
      );
      return base;
    }
  }

  private async readWithBudget(question: string, user: AuthUser) {
    const controller = new AbortController();
    const execution = currentAnswerExecution();
    const signal = execution
      ? AbortSignal.any([controller.signal, execution.signal])
      : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('Directed route evidence deadline exceeded');
        controller.abort(error);
        reject(error);
      }, DIRECTED_ROUTE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([
        this.routes.read(question, user, signal),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
