// @vitest-environment happy-dom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { authStorage } from './api';
import { indexUpgradesApi } from './index-upgrades-api';
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
describe('upgrade HTTP boundary', () => {
  it('does not send bulk operations or clear authentication in demo mode', async () => {
    sessionStorage.setItem('knowbase-mock', '1');
    sessionStorage.setItem('knowbase-access-token', 'demo');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(
      indexUpgradesApi.preview({ intervalMs: 1000 }),
    ).rejects.toThrow('演示模式不执行索引升级');
    expect(fetch).not.toHaveBeenCalled();
    expect(authStorage.getToken()).toBe('demo');
  });
  it('sends a targeted retry and preserves 202 acceptance as acceptance', async () => {
    sessionStorage.setItem('knowbase-access-token', 'token');
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ accepted: true }), { status: 202 }),
      );
    vi.stubGlobal('fetch', fetch);
    expect(await indexUpgradesApi.command('plan', 'retry', 'task')).toEqual({
      accepted: true,
    });
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/v1/index-upgrades/plan/tasks/task/retry',
    );
    expect(fetch.mock.calls[0][1].headers.get('Authorization')).toBe(
      'Bearer token',
    );
  });
  it('uses the selected workspace for document index status and disables cached responses', async () => {
    authStorage.set({
      accessToken: 'token',
      user: {
        id: 'user',
        username: 'reader',
        displayName: 'Reader',
        team: null,
        role: 'MEMBER',
        workspace: {
          id: 'organization',
          name: 'Organization',
          kind: 'ORGANIZATION',
          role: 'MEMBER',
        },
      },
    });
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ version: 1, attempts: [] })),
      );
    vi.stubGlobal('fetch', fetch);
    await indexUpgradesApi.status('document');
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/v1/documents/document/index-status',
    );
    expect(fetch.mock.calls[0][1].headers.get('X-Workspace-Id')).toBe(
      'organization',
    );
    expect(fetch.mock.calls[0][1].cache).toBe('no-store');
  });
});
