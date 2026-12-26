import { setTimeout as delay } from 'node:timers/promises';
import {
  ANSWER_MODEL_TIMEOUT_MS,
  ANSWER_MODEL_MAX_OUTPUT_TOKENS,
} from './answer-budget';
import {
  ANSWER_MAX_MODEL_CALLS,
  ANSWER_MAX_RESERVED_TOKENS,
} from './answer-workflow-budget';
import {
  checkAnswerDeadline,
  currentAnswerExecution,
} from './answer-execution';
import { AnswerFailure } from './answer-failure';
import { classifyModelFailure } from './model-failure-classifier';
import { emitAnswerTelemetry } from '../observability/answer-telemetry';
import {
  captureModelFailure,
  observeModelCall,
} from '../observability/model-call-telemetry';

function primaryConnectionRefused(error: unknown): boolean {
  let refused = false;
  for (
    let depth = 0;
    depth < 4 && error && typeof error === 'object';
    depth++
  ) {
    const cause = error as {
      status?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    if (typeof cause.status === 'number') return false;
    if (cause.code === 'ECONNREFUSED') refused = true;
    error = cause.cause;
  }
  return refused;
}

// Only transport recovery lives here; content/citation repair is a separate step.
export async function invokeWithModelRecovery<T>(
  invoke: (signal: AbortSignal) => Promise<T>,
  model = 'unknown',
  prompt?: string,
  backup?: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const execution = currentAnswerExecution();
  let localRetryUsed = false;
  let request = invoke;
  while (true) {
    checkAnswerDeadline();
    if (execution) {
      const reservation =
        prompt === undefined
          ? 0
          : Buffer.byteLength(
              JSON.stringify([{ role: 'user', content: prompt }]),
            ) +
            ANSWER_MODEL_MAX_OUTPUT_TOKENS +
            256;
      if (
        execution.modelCalls >=
          (execution.modelCallLimit ?? ANSWER_MAX_MODEL_CALLS) ||
        (execution.reservedModelTokens ?? 0) + reservation >
          (execution.reservedTokenLimit ?? ANSWER_MAX_RESERVED_TOKENS)
      )
        throw new AnswerFailure(
          'ANSWER_BUDGET_EXCEEDED',
          'Answer model budget exhausted',
        );
      execution.reservedModelTokens =
        (execution.reservedModelTokens ?? 0) + reservation;
    }
    let refused = false;
    try {
      if (execution) execution.modelCalls++;
      return await observeModelCall(model, async () => {
        try {
          return await invokeOnce(request, execution?.signal);
        } catch (error) {
          checkAnswerDeadline();
          refused = Boolean(
            execution &&
            backup &&
            request === invoke &&
            primaryConnectionRefused(error),
          );
          throw classifyModelFailure(error);
        }
      });
    } catch (error) {
      checkAnswerDeadline();
      const failure = classifyModelFailure(error);
      if (execution) execution.lastFailureCode = failure.code;
      const waitMs = Math.max(
        failure.retryAfterMs ?? 0,
        250 + Math.floor(Math.random() * 251),
      );
      const remainingMs = execution
        ? execution.expiresAt - Date.now()
        : Infinity;
      // Never repeat a timed-out generation or consume the final answer budget
      // waiting through a long rate limit. One recovery across citation repair too.
      if (
        !failure.transient ||
        (execution?.transportRetryUsed ?? localRetryUsed) ||
        waitMs > 2000 ||
        remainingMs < waitMs + 5000
      )
        throw failure;
      localRetryUsed = true;
      if (execution) {
        execution.transportRetryUsed = true;
        execution.transportRetries++;
      }
      if (backup && refused) request = backup;
      emitAnswerTelemetry({
        event: 'rag.answer.retry',
        waitMs,
        errorCode: failure.code,
        ...(refused ? { strategy: 'gateway_failover' as const } : {}),
      });
      try {
        await delay(waitMs, undefined, { signal: execution?.signal });
      } catch {
        checkAnswerDeadline();
        throw failure;
      }
    }
  }
}

async function invokeOnce<T>(
  invoke: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
): Promise<T> {
  if (parent?.aborted) throw parent.reason;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    const stop = (error: AnswerFailure) => {
      controller.abort(error);
      reject(error);
    };
    onAbort = () => stop(parent!.reason);
    parent?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(
      () => stop(new AnswerFailure('MODEL_TIMEOUT', 'Chat model timed out')),
      ANSWER_MODEL_TIMEOUT_MS,
    );
  });
  try {
    controller.signal.throwIfAborted();
    const result = await Promise.race([invoke(controller.signal), deadline]);
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    captureModelFailure(error, 'invoke');
    throw error;
  } finally {
    clearTimeout(timer);
    if (onAbort) parent?.removeEventListener('abort', onAbort);
  }
}
