import { describe, expect, it, vi } from 'vitest';
import { AnswerFailureFilter } from './answer-failure.filter';
import { AnswerFailure, AnswerFailureCode } from './answer-failure';

describe('answer failure HTTP boundary', () => {
  it('does not write to a disconnected response', () => {
    const response = {
      destroyed: true,
      status: vi.fn(),
      json: vi.fn(),
      setHeader: vi.fn(),
    };
    const host = { switchToHttp: () => ({ getResponse: () => response }) };
    new AnswerFailureFilter().catch(
      new AnswerFailure('ANSWER_CANCELLED', 'caller left'),
      host as any,
    );
    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).not.toHaveBeenCalled();
  });
  it.each<[AnswerFailureCode, number]>([
    ['ANSWER_CANCELLED', 499],
    ['ANSWER_TIMEOUT', 504],
    ['ANSWER_BUDGET_EXCEEDED', 429],
    ['MODEL_TIMEOUT', 504],
    ['MODEL_RATE_LIMITED', 503],
    ['MODEL_PAYMENT_REQUIRED', 503],
    ['MODEL_UNAVAILABLE', 503],
    ['MODEL_CONFIGURATION_ERROR', 503],
    ['MODEL_INVALID_RESPONSE', 502],
    ['MODEL_OUTPUT_LIMIT', 502],
    ['ANSWER_SOURCE_CHANGED', 409],
    ['ANSWER_ACCESS_UNAVAILABLE', 503],
  ])('maps %s to %s without exposing internal details', (code, status) => {
    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
      setHeader: vi.fn(),
    };
    const host = { switchToHttp: () => ({ getResponse: () => response }) };
    new AnswerFailureFilter().catch(
      new AnswerFailure(code, 'secret-key raw-body private-url'),
      host as any,
    );
    expect(response.status).toHaveBeenCalledWith(status);
    const body = response.json.mock.calls[0][0];
    expect(body).toMatchObject({
      statusCode: status,
      code,
      message: expect.any(String),
    });
    expect(body).not.toHaveProperty('answer');
    expect(JSON.stringify(body)).not.toMatch(
      /secret-key|raw-body|private-url/,
    );
  });
});
