import { HttpException, Injectable, Logger } from '@nestjs/common';
import {
  AnswerTelemetry,
  safeErrorCode,
  withAnswerTelemetry,
} from '../observability/answer-telemetry';
import type { TelemetryEvent } from '../observability/answer-telemetry.types';
import type { WikiSourceReviewPage } from './wiki-source-review.store';

type Operation = 'generate' | 'rebuild' | 'source_reviews';
type ReviewCounts = {
  returned: number;
  hasMore: boolean;
  reasons: Record<string, number>;
};

function failureCode(error: unknown) {
  if (!(error instanceof HttpException)) return safeErrorCode(error);
  return (
    (
      {
        400: 'INVALID_INPUT',
        403: 'FORBIDDEN',
        404: 'NOT_AVAILABLE',
        409: 'CONFLICT',
        429: 'RATE_LIMITED',
        502: 'INVALID_DRAFT',
      } as Record<number, string>
    )[error.getStatus()] ?? 'HTTP_ERROR'
  );
}

function modelName(value: string) {
  return /^[a-z0-9][a-z0-9_.:/-]{0,119}$/iu.test(value) &&
    !value.includes('://')
    ? value
    : 'unknown';
}

function details(
  event: TelemetryEvent,
  failedStage?: string,
  review?: ReviewCounts,
) {
  switch (event.event) {
    case 'rag.answer.started':
      return { event: 'wiki.operation.started' };
    case 'rag.answer.stage':
      return {
        event: 'wiki.operation.stage',
        stage: event.name,
        latencyMs: event.latencyMs,
        outcome: event.outcome,
      };
    case 'rag.answer.model':
      return {
        event: 'wiki.operation.model',
        model: modelName(event.model),
        latencyMs: event.latencyMs,
        outcome: event.outcome,
        ...(event.errorCode ? { errorCode: event.errorCode } : {}),
        usage: event.usage,
        finishReason: event.finishReason,
      };
    case 'rag.answer.completed':
    case 'rag.answer.failed':
      return {
        event:
          event.event === 'rag.answer.completed'
            ? 'wiki.operation.completed'
            : 'wiki.operation.failed',
        status: event.status,
        latencyMs: event.latencyMs,
        ...(event.errorCode ? { errorCode: event.errorCode } : {}),
        ...(failedStage ? { stage: failedStage } : {}),
        modelCalls: event.modelCalls,
        usage: event.usage,
        ...(review ? { review } : {}),
      };
  }
}

const reviewReasons = [
  'deleted',
  'unpublished',
  'revision_changed',
  'index_changed',
] as const;

function countReviews({ items, next }: WikiSourceReviewPage): ReviewCounts {
  const reasons = Object.fromEntries(
    reviewReasons.map((reason) => [reason, 0]),
  );
  for (const item of items)
    for (const reason of reviewReasons)
      if (item.reasons.includes(reason)) reasons[reason]++;
  return { returned: items.length, hasMore: Boolean(next), reasons };
}

@Injectable()
export class WikiTelemetryService {
  private readonly logger = new Logger(WikiTelemetryService.name);

  observeDraft<T>(
    operation: 'generate' | 'rebuild',
    requestId: string,
    run: () => Promise<T>,
  ) {
    return this.observe(operation, requestId, run);
  }

  observeSourceReviews(
    requestId: string,
    run: () => Promise<WikiSourceReviewPage>,
  ) {
    return this.observe('source_reviews', requestId, run, countReviews);
  }

  private async observe<T>(
    operation: Operation,
    requestId: string,
    run: () => Promise<T>,
    count?: (result: T) => ReviewCounts,
  ): Promise<T> {
    let lastStage: string | undefined;
    let review: ReviewCounts | undefined;
    const telemetry = new AnswerTelemetry((event) => {
      if (event.event === 'rag.answer.stage' && event.outcome !== 'completed')
        lastStage ??= event.name;
      const entry = details(event, lastStage, review);
      if (!entry) return;
      const message = JSON.stringify({
        ...entry,
        schemaVersion: 1,
        operation,
        requestId: event.requestId,
      });
      if (entry.event === 'wiki.operation.failed') this.logger.warn(message);
      else this.logger.log(message);
    }, requestId);
    try {
      const result = await withAnswerTelemetry(telemetry, run);
      if (count) {
        try {
          review = count(result);
        } catch {
          review = undefined;
        }
      }
      telemetry.finish({ status: 'success' });
      return result;
    } catch (error) {
      telemetry.finish({ status: 'error', errorCode: failureCode(error) });
      throw error;
    }
  }
}
