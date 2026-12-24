import { AsyncLocalStorage } from 'node:async_hooks';
import { ConfigService } from '@nestjs/config';
import { integerOption } from '../../ingestion/numeric-option';
import { GraphExtractionTimeoutError } from './graph-extractor.types';

function boundedOption(
  config: ConfigService,
  key: string,
  fallback: number,
  maximum: number,
) {
  const value = integerOption(config, key, fallback);
  if (value > maximum) throw new Error(`${key} must be <= ${maximum}`);
  return value;
}

export class GraphExtractionRequest {
  readonly maxTokens: number;
  readonly timeoutMs: number;
  private readonly deadline = new AsyncLocalStorage<AbortSignal>();

  constructor(config: ConfigService) {
    this.maxTokens = boundedOption(
      config,
      'OLLAMA_KG_MAX_OUTPUT_TOKENS',
      768,
      8192,
    );
    this.timeoutMs = boundedOption(
      config,
      'OLLAMA_KG_TIMEOUT_MS',
      35000,
      120000,
    );
  }

  readonly fetch: typeof fetch = (input, options) => {
    const deadline = this.deadline.getStore();
    if (!deadline) throw new Error('Missing graph extraction deadline');
    const transport =
      options?.signal ?? (input instanceof Request ? input.signal : undefined);
    return globalThis.fetch(input, {
      ...options,
      signal: transport ? AbortSignal.any([deadline, transport]) : deadline,
    });
  };

  async run<Result>(invoke: () => Promise<Result>): Promise<Result> {
    const deadline = AbortSignal.timeout(this.timeoutMs);
    try {
      const result = await this.deadline.run(deadline, invoke);
      deadline.throwIfAborted();
      return result;
    } catch (error) {
      if (deadline.aborted)
        throw new GraphExtractionTimeoutError(this.timeoutMs);
      throw error;
    }
  }
}
