import { AsyncLocalStorage } from 'node:async_hooks';
import { AnswerFailure } from './answer-failure';

// One execution owns the total deadline across retrieval, repair and recovery.
const ANSWER_TOTAL_TIMEOUT_MS = 45000;

export interface AnswerExecution {
  readonly signal: AbortSignal;
  cancel(error: AnswerFailure): void;
  readonly expiresAt: number;
  transportRetryUsed: boolean;
  modelCalls: number;
  reservedModelTokens?: number;
  modelCallLimit?: number;
  reservedTokenLimit?: number;
  transportRetries: number;
  lastFailureCode?: string;
  stage: 'retrieval' | 'context' | 'generation' | 'citation';
}
const executions = new AsyncLocalStorage<AnswerExecution>();
export const currentAnswerExecution = () => executions.getStore();

export function checkAnswerDeadline(): void {
  const execution = currentAnswerExecution();
  if (execution?.signal.aborted) throw execution.signal.reason;
  if (execution && Date.now() >= execution.expiresAt)
    throw new AnswerFailure('ANSWER_TIMEOUT', 'Answer deadline exceeded');
}

export async function runWithAnswerDeadline<T>(
  work: (execution: AnswerExecution) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (error: AnswerFailure) => void = () => {};
  const execution: AnswerExecution = {
    cancel: (error) => cancel(error),
    signal: controller.signal,
    expiresAt: Date.now() + ANSWER_TOTAL_TIMEOUT_MS,
    transportRetryUsed: false,
    stage: 'retrieval',
    modelCalls: 0,
    transportRetries: 0,
  };
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    const stop = (error: AnswerFailure) => {
      if (controller.signal.aborted) return;
      controller.abort(error);
      reject(error);
    };
    cancel = stop;
    onAbort = () =>
      stop(
        signal?.reason instanceof AnswerFailure
          ? signal.reason
          : new AnswerFailure(
              'ANSWER_CANCELLED',
              'Answer caller disconnected',
            ),
      );
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    timer = setTimeout(() => {
      const error = new AnswerFailure(
        'ANSWER_TIMEOUT',
        'Answer deadline exceeded',
      );
      stop(error);
    }, ANSWER_TOTAL_TIMEOUT_MS);
  });
  try {
    return await executions.run(execution, async () => {
      const result = await Promise.race([
        Promise.resolve().then(() => {
          checkAnswerDeadline();
          return work(execution);
        }),
        timeout,
      ]);
      checkAnswerDeadline();
      return result;
    });
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}
