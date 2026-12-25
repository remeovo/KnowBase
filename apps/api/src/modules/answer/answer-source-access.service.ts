import { Injectable } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { HybridSearchItem } from '../search/hybrid-search.service';
import { AnswerExecution } from './answer-execution';
import { AnswerFailure } from './answer-failure';
import {
  AnswerSourceAccessStore,
  AnswerSourceRevision,
} from './answer-source-access.store';

const SOURCE_CHECK_INTERVAL_MS = 250;

export interface AnswerSourceLease {
  close(): void;
  publish(send: () => void): Promise<void>;
}

function safeFailure(error: unknown): AnswerFailure {
  return error instanceof AnswerFailure
    ? error
    : new AnswerFailure(
        'ANSWER_ACCESS_UNAVAILABLE',
        'Answer source access check failed',
      );
}

function sourceRevisions(
  items: HybridSearchItem[],
): AnswerSourceRevision[] {
  const revisions = new Map<string, AnswerSourceRevision>();
  for (const item of items) {
    const sources = item.sourceRevisions ?? [
      { documentId: item.documentId, version: item.documentVersion! },
    ];
    if (
      !sources.length ||
      !sources.some((source) => source.documentId === item.documentId)
    )
      throw new AnswerFailure(
        'ANSWER_SOURCE_CHANGED',
        'Answer source identity is missing',
      );
    for (const source of sources) {
      if (
        !source.documentId ||
        !Number.isSafeInteger(source.version) ||
        source.version <= 0 ||
        (revisions.has(source.documentId) &&
          revisions.get(source.documentId)?.version !== source.version)
      )
        throw new AnswerFailure(
          'ANSWER_SOURCE_CHANGED',
          'Answer source revision is missing or inconsistent',
        );
      if (!revisions.has(source.documentId))
        revisions.set(source.documentId, {
          documentId: source.documentId,
          version: source.version,
        });
    }
    for (const index of item.sourceIndexRevisions ?? []) {
      const revision = revisions.get(index.documentId);
      const existing = revision?.indexes?.find(
        ({ pipeline }) => pipeline === index.pipeline,
      );
      if (
        !revision ||
        revision.version !== index.version ||
        !index.generation ||
        (existing && existing.generation !== index.generation)
      )
        throw new AnswerFailure(
          'ANSWER_SOURCE_CHANGED',
          'Answer index revision is missing or inconsistent',
        );
      if (!existing)
        (revision.indexes ??= []).push({
          pipeline: index.pipeline,
          generation: index.generation,
        });
    }
  }
  return [...revisions.values()].sort((left, right) =>
    left.documentId.localeCompare(right.documentId),
  );
}

@Injectable()
export class AnswerSourceAccessService {
  constructor(private readonly store: AnswerSourceAccessStore) {}

  async watch(
    items: HybridSearchItem[],
    user: AuthUser | undefined,
    execution: AnswerExecution,
  ): Promise<AnswerSourceLease> {
    const revisions = sourceRevisions(items);
    const check = () => {
      if (execution.signal.aborted) throw execution.signal.reason;
    };
    try {
      await this.store.validate(revisions, user);
    } catch (error) {
      throw safeFailure(error);
    }
    check();
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = () => {
      closed = true;
      clearTimeout(timer);
      execution.signal.removeEventListener('abort', close);
    };
    const poll = async () => {
      if (closed) return;
      try {
        await this.store.validate(revisions, user);
      } catch (error) {
        if (!closed) execution.cancel(safeFailure(error));
      }
      if (!closed)
        timer = setTimeout(() => void poll(), SOURCE_CHECK_INTERVAL_MS);
    };
    execution.signal.addEventListener('abort', close, { once: true });
    if (revisions.length)
      timer = setTimeout(() => void poll(), SOURCE_CHECK_INTERVAL_MS);
    return {
      close,
      publish: async (send) => {
        // An outstanding poll must not abort a response already published.
        close();
        check();
        try {
          await this.store.publish(revisions, user, () => {
            check();
            send();
          });
        } catch (error) {
          throw safeFailure(error);
        }
      },
    };
  }
}
