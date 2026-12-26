import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithGatewayDiagnostics } from './litellm-fetch';
afterEach(() => vi.unstubAllGlobals());
describe('LiteLLM provider header normalization', () => {
  it('exposes prefixed Retry-After without changing status, body or cancellation', async () => {
    const response = new Response('private error', {
      status: 429,
      headers: { 'llm_provider-retry-after': '10' },
    });
    const fetcher = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController(),
      init = { signal: controller.signal };
    const result = await fetchWithGatewayDiagnostics(
      'http://gateway.test',
      init,
    );
    expect(fetcher).toHaveBeenCalledWith('http://gateway.test', {
      ...init,
      redirect: 'manual',
    });
    expect(result.status).toBe(429);
    expect(result.headers.get('retry-after')).toBe('10');
    expect(await result.text()).toBe('private error');
  });
  it.each([200, 503])(
    'preserves existing retry-after and successful responses: %s',
    async (status) => {
      const response = new Response('body', {
        status,
        headers: {
          'retry-after': '2',
          'llm_provider-retry-after': '10',
        },
      });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
      expect(await fetchWithGatewayDiagnostics('http://gateway.test')).toBe(
        response,
      );
    },
  );
});
