import { AsyncLocalStorage } from 'node:async_hooks';
import {
  emitAnswerTelemetry,
  onAnswerFinished,
  safeErrorCode,
} from './answer-telemetry';
import { readTokenUsage, TokenUsage } from './token-usage';
import { AnswerFailure } from '../answer/answer-failure';
import type { ModelTransportTiming } from './answer-telemetry.types';
import {
  ModelFailureDiagnostic,
  readModelFailureDiagnostic,
} from './model-failure-diagnostic';

type Purpose =
  | 'initial'
  | 'citation_repair'
  | 'query_refinement'
  | 'question_analysis'
  | 'evidence_assessment'
  | 'answer_review';
interface ModelCall {
  started: number;
  ended: boolean;
  usage: TokenUsage;
  finishReason: string | null;
  failure?: ModelFailureDiagnostic;
  transport?: ModelTransportTiming;
  returnedModel?: string;
  cacheReadTokens?: number;
}
const calls = new AsyncLocalStorage<ModelCall>();
const purposes = new AsyncLocalStorage<Purpose>();
const routes = new AsyncLocalStorage<
  { provider: 'litellm'; revision: string } | undefined
>();

export function withModelRoute<T>(
  route: { provider: 'litellm'; revision: string } | undefined,
  work: () => T,
): T {
  return routes.run(route, work);
}

// Observe fetch returning headers without reading, cloning or wrapping its body.
export function beginModelFetchObservation(): () => void {
  const call = calls.getStore();
  if (!call || call.ended) return () => {};
  const timing = (call.transport ??= {
    fetchCount: 0,
    responseCount: 0,
  });
  timing.fetchCount++;
  let observed = false;
  return () => {
    if (observed || call.ended) return;
    observed = true;
    const elapsedMs = Math.max(0, performance.now() - call.started);
    timing.responseCount++;
    timing.firstResponseHeadersMs ??= elapsedMs;
    timing.lastResponseHeadersMs = elapsedMs;
  };
}

export function captureModelFailure(
  error: unknown,
  phase: ModelFailureDiagnostic['phase'],
): void {
  const call = calls.getStore();
  if (!call || call.ended) return;
  // Diagnostics are best effort; unusual SDK error getters must not alter recovery.
  try {
    call.failure ??= readModelFailureDiagnostic(error, phase);
    if (error instanceof AnswerFailure) {
      // Only invokeOnce supplies local budget/cancellation failures here.
      switch (error.code) {
        case 'MODEL_TIMEOUT':
          call.failure.deadline = 'model';
          break;
        case 'ANSWER_TIMEOUT':
          call.failure.deadline = 'answer';
          break;
        case 'ANSWER_CANCELLED':
          call.failure.deadline = 'caller';
          break;
      }
    }
  } catch {
    /* No raw error fallback: it could contain credentials or private text. */
  }
}

export function withModelPurpose<T>(purpose: Purpose, work: () => T): T {
  return purposes.run(purpose, work);
}

export function captureModelResponse(response: {
  usage_metadata?: unknown;
  response_metadata?: Record<string, unknown>;
}): void {
  const call = calls.getStore();
  if (!call || call.ended) return;
  call.usage = readTokenUsage(response);
  const returnedModel = response.response_metadata?.model_name;
  if (
    typeof returnedModel === 'string' &&
    /^[a-zA-Z0-9_.:/-]{1,120}$/.test(returnedModel)
  )
    call.returnedModel = returnedModel;
  const usage = response.usage_metadata as
    { input_token_details?: { cache_read?: unknown } } | undefined;
  const cacheRead = usage?.input_token_details?.cache_read;
  if (
    typeof cacheRead === 'number' &&
    Number.isSafeInteger(cacheRead) &&
    cacheRead >= 0 &&
    call.usage.inputTokens !== null &&
    cacheRead <= call.usage.inputTokens
  )
    call.cacheReadTokens = cacheRead;
  const reason =
    response.response_metadata?.done_reason ??
    response.response_metadata?.finish_reason;
  // Only known finish categories go to local telemetry, never provider text.
  call.finishReason = [
    'stop',
    'length',
    'content_filter',
    'tool_calls',
  ].includes(String(reason))
    ? String(reason)
    : null;
}

export async function observeModelCall<T>(
  model: string,
  work: () => Promise<T>,
): Promise<T> {
  const call: ModelCall = {
    started: performance.now(),
    ended: false,
    usage: { inputTokens: null, outputTokens: null, totalTokens: null },
    finishReason: null,
  };
  const startedAt = new Date().toISOString();
  const purpose = purposes.getStore() ?? 'initial';
  return calls.run(call, async () => {
    const end = (
      outcome: 'completed' | 'error' | 'interrupted',
      errorCode?: string,
    ) => {
      if (call.ended) return;
      call.ended = true;
      const latencyMs = Math.max(0, performance.now() - call.started);
      emitAnswerTelemetry({
        event: 'rag.answer.model',
        model,
        purpose,
        startedAt,
        latencyMs,
        outcome,
        errorCode,
        usage: call.usage,
        finishReason: call.finishReason,
        ...(routes.getStore() ? { gateway: routes.getStore() } : {}),
        ...(call.returnedModel
          ? { returnedModel: call.returnedModel }
          : {}),
        ...(call.cacheReadTokens !== undefined
          ? { cacheReadTokens: call.cacheReadTokens }
          : {}),
        ...(call.failure ? { failure: call.failure } : {}),
        ...(call.transport
          ? {
              transport: {
                ...call.transport,
                ...(call.transport.lastResponseHeadersMs !== undefined
                  ? {
                      // Includes body delivery and SDK parsing, not just inference.
                      afterResponseHeadersMs: Math.max(
                        0,
                        latencyMs - call.transport.lastResponseHeadersMs,
                      ),
                    }
                  : {}),
              },
            }
          : {}),
      });
    };
    const unsubscribe = onAnswerFinished((code) =>
      end('interrupted', code),
    );
    try {
      const result = await work();
      end('completed');
      return result;
    } catch (error) {
      end('error', safeErrorCode(error));
      throw error;
    } finally {
      unsubscribe();
    }
  });
}
