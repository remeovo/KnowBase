import { describe, expect, it } from 'vitest';
import { createApiError, httpError, requestFailure } from './api-error';

describe('API error presentation', () => {
  it('shows source changes as a stopped answer with no automatic retry and trusted copy', () => {
    const error = httpError(409, {
      code: 'ANSWER_SOURCE_CHANGED',
      message: 'secret source',
      retryable: true,
    });
    expect(requestFailure(error)).toMatchObject({
      code: 'ANSWER_SOURCE_CHANGED',
      action: 'edit_input',
      retryable: false,
    });
    expect(error.message).toContain('本次问答已停止');
    expect(error.message).not.toContain('secret');
    expect(httpError(500, { code: 'ANSWER_SOURCE_CHANGED' }).code).toBe(
      'SERVICE_UNAVAILABLE',
    );
  });

  it('shows the recognized model payment failure as an admin action without trusting provider text', () => {
    const error = httpError(503, {
      code: 'MODEL_PAYMENT_REQUIRED',
      message: 'private provider billing secret',
      retryable: true,
    });
    expect(requestFailure(error)).toMatchObject({
      code: 'MODEL_PAYMENT_REQUIRED',
      action: 'contact_admin',
      retryable: false,
    });
    expect(error.message).toContain('计费');
    expect(error.message).not.toContain('private');
    expect(httpError(500, { code: 'MODEL_PAYMENT_REQUIRED' }).code).toBe(
      'SERVICE_UNAVAILABLE',
    );
  });

  it.each([
    [401, '登录已失效', false],
    [403, '权限', false],
    [404, '不存在', false],
    [409, '状态已发生变化', false],
    [413, '过大', false],
    [415, '格式', false],
    [408, '用时较长', true],
    [429, '频繁', true],
    [500, '服务暂时', true],
    [502, '服务暂时', true],
    [503, '服务暂时', true],
    [504, '用时较长', true],
  ])('maps status %i to actionable copy', (status, text, retryable) => {
    const error = httpError(status as number, {
      message: 'upstream database password=secret',
    });
    expect(error.message).toContain(text);
    expect(error.message).not.toContain('secret');
    expect(error.retryable).toBe(retryable);
    expect(error.status).toBe(status);
  });

  it('distinguishes rejected credentials from expired sessions', () => {
    expect(httpError(401, null, true).message).toContain('账号或密码不正确');
    expect(httpError(401, null).message).toContain('重新登录');
  });

  it('translates known validation arrays and document lifecycle errors', () => {
    const validation = httpError(400, {
      message: [
        'question must be a string',
        'question must be longer than or equal to 1 characters',
      ],
    });
    expect(validation.message).toBe('请输入文字问题。 请先输入你的问题。');
    expect(validation.retryable).toBe(false);
    expect(
      httpError(422, { message: 'document parsing is not ready' }).message,
    ).toContain('未解析完成');
  });

  it.each([
    null,
    'HTML error',
    [],
    { message: '<script>database failed</script>' },
    { message: { reason: 'internal' } },
    { message: ['file is required', 'private error'] },
    { message: 'constructor' },
    { message: '__proto__' },
  ])('uses a safe fallback for unknown response %j', (body) => {
    expect(httpError(400, body).message).toBe(
      '提交的内容不符合要求，请检查后再试。',
    );
  });

  it('does not trust a business-looking message from a server failure', () => {
    expect(httpError(500, { message: 'file is required' }).message).toContain(
      '服务暂时',
    );
    expect(httpError(418, { message: 'private error' }).message).not.toContain(
      'private',
    );
  });

  it('hides arbitrary client exceptions as well', () => {
    expect(
      requestFailure(new Error('stack with private data')).message,
    ).not.toContain('private');
    expect(
      requestFailure(createApiError('NETWORK_ERROR', { kind: 'network' })),
    ).toEqual({
      code: 'NETWORK_ERROR',
      message: '无法连接服务，请检查网络连接后重试。',
      action: 'retry',
      retryable: true,
    });
  });

  it.each([
    ['FILE_REQUIRED', 'edit_input', false],
    ['AUTH_REQUIRED', 'login', false],
    ['SERVICE_UNAVAILABLE', 'retry', true],
    ['UPLOAD_UNCONFIRMED', 'check_result', false],
  ] as const)(
    'creates %s with a stable recovery action',
    (code, action, retryable) => {
      expect(requestFailure(createApiError(code))).toMatchObject({
        code,
        action,
        retryable,
      });
    },
  );

  it('prefers recognized server codes over changing message text', () => {
    expect(
      httpError(400, {
        code: 'FILE_UNSUPPORTED',
        message: 'arbitrary upstream text',
      }),
    ).toMatchObject({
      code: 'FILE_UNSUPPORTED',
      action: 'edit_input',
      retryable: false,
    });
    expect(
      httpError(400, {
        code: 'FILE_UNSUPPORTED',
        message: 'private detail',
      }).message,
    ).not.toContain('private');
    expect(httpError(500, { code: 'FILE_UNSUPPORTED' }).code).toBe(
      'SERVICE_UNAVAILABLE',
    );
    expect(httpError(400, { code: '__proto__' }).code).toBe(
      'VALIDATION_FAILED',
    );
    expect(httpError(400, { code: 'AUTH_REQUIRED' }).code).toBe(
      'VALIDATION_FAILED',
    );
  });

  it.each([
    createApiError('NETWORK_ERROR', { kind: 'network' }),
    createApiError('REQUEST_INTERRUPTED', { kind: 'timeout' }),
    createApiError('INVALID_RESPONSE', { kind: 'response', status: 201 }),
    httpError(408, null),
    httpError(500, null),
    httpError(502, null),
    httpError(504, null),
    new Error('internal secret'),
  ])('requires result verification for ambiguous uploads', (error) => {
    expect(requestFailure(error, 'upload')).toMatchObject({
      code: 'UPLOAD_UNCONFIRMED',
      action: 'check_result',
      retryable: false,
    });
    expect(requestFailure(error, 'upload').message).not.toContain('secret');
  });

  it.each([400, 401, 403, 413, 415, 429])(
    'keeps explicit upload rejection %i actionable',
    (status) => {
      const error = httpError(status, null);
      expect(requestFailure(error, 'upload')).toEqual(requestFailure(error));
    },
  );
});

it('distinguishes the answer budget from retryable rate limits', () => {
  const failure = requestFailure(
    httpError(429, { code: 'ANSWER_BUDGET_EXCEEDED', message: 'secret' }),
  );
  expect(failure).toMatchObject({
    code: 'ANSWER_BUDGET_EXCEEDED',
    retryable: false,
    action: 'edit_input',
  });
  expect(failure.message).not.toContain('secret');
  expect(httpError(500, { code: 'ANSWER_BUDGET_EXCEEDED' }).code).toBe(
    'SERVICE_UNAVAILABLE',
  );
});
