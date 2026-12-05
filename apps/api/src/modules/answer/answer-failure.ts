// Safe failure categories: never expose provider bodies, URLs or credentials.
export type AnswerFailureCode =
  | 'ANSWER_SOURCE_CHANGED'
  | 'ANSWER_ACCESS_UNAVAILABLE'
  | 'ANSWER_CANCELLED'
  | 'ANSWER_TIMEOUT'
  | 'ANSWER_BUDGET_EXCEEDED'
  | 'MODEL_TIMEOUT'
  | 'MODEL_RATE_LIMITED'
  | 'MODEL_PAYMENT_REQUIRED'
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_CONFIGURATION_ERROR'
  | 'MODEL_INVALID_RESPONSE'
  | 'MODEL_OUTPUT_LIMIT';

export class AnswerFailure extends Error {
  constructor(
    readonly code: AnswerFailureCode,
    message: string,
    readonly retryAfterMs?: number,
    readonly transient = false,
  ) {
    super(message);
    this.name = 'AnswerFailure';
  }
}
