import { describe, expect, it, vi } from 'vitest';
import { AuthGuard } from './auth.guard';
import { legacyAdminPasswordHash } from './legacy-admin';
const fixture = (
  ticket = true,
  key = 'assets/doc/a',
  scope = 'storage_object',
) => {
  const request = {
    headers: ticket ? {} : { authorization: 'Bearer token' },
    query: ticket ? { ticket: 'scoped', key } : {},
    user: undefined,
  };
  const jwt = {
    verifyAsync: vi.fn(async () => ({
      sub: 'user',
      purpose: scope,
      key: 'assets/doc/a',
    })),
  };
  const users = {
    findById: vi.fn(async () => ({ id: 'user' })),
    toAuthUser: vi.fn((user) => user),
  };
  const reflector = {
    getAllAndOverride: vi.fn(() => false),
    get: vi.fn(() => true),
  };
  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  };
  return {
    guard: new AuthGuard(reflector as any, jwt as any, users as any),
    context,
    jwt,
    reflector,
    request,
    users,
  };
};
describe('resource ticket authentication', () => {
  it('accepts only the bound object and reloads the current user', async () => {
    const f = fixture();
    expect(await f.guard.canActivate(f.context as any)).toBe(true);
    expect(f.users.findById).toHaveBeenCalledWith('user');
    expect(f.request.user).toEqual({ id: 'user' });
  });
  it('rejects cross-object, cross-endpoint and inactive user ticket use', async () => {
    const wrong = fixture(true, 'assets/doc/b');
    await expect(wrong.guard.canActivate(wrong.context as any)).rejects.toThrow(
      'scope',
    );
    const bearer = fixture(false);
    await expect(
      bearer.guard.canActivate(bearer.context as any),
    ).rejects.toThrow('scope');
    const endpoint = fixture();
    endpoint.reflector.get.mockReturnValue(false);
    await expect(
      endpoint.guard.canActivate(endpoint.context as any),
    ).rejects.toThrow('authentication');
    const inactive = fixture();
    inactive.users.findById.mockResolvedValueOnce(null as any);
    await expect(
      inactive.guard.canActivate(inactive.context as any),
    ).rejects.toThrow('inactive');
  });
});

it.each([true, false])(
  'returns 503 if the account lookup fails after verifying a valid token (ticket=%s)',
  async (ticket) => {
    const f = fixture(ticket);
    if (!ticket)
      f.jwt.verifyAsync.mockResolvedValue({
        sub: 'user',
        key: undefined,
        purpose: undefined,
      } as any);
    f.users.findById.mockRejectedValueOnce(
      new Error('private database details'),
    );
    await expect(f.guard.canActivate(f.context as any)).rejects.toMatchObject({
      status: 503,
      response: { message: 'Unable to verify the account at this time' },
    });
    expect(f.request.user).toBeUndefined();
    expect(f.users.toAuthUser).not.toHaveBeenCalled();
    expect(await f.guard.canActivate(f.context as any)).toBe(true);
  },
);

it('rejects an invalid token before reading the account', async () => {
  const f = fixture();
  f.jwt.verifyAsync.mockRejectedValueOnce(new Error('invalid signature'));
  await expect(f.guard.canActivate(f.context as any)).rejects.toMatchObject({
    status: 401,
  });
  expect(f.users.findById).not.toHaveBeenCalled();
});

it('rejects real expired signed tickets', async () => {
  const { JwtService } = await import('@nestjs/jwt');
  const jwt = new JwtService({ secret: 'test-only-signing-secret' });
  const f = fixture();
  (f.request.query as any).ticket = await jwt.signAsync(
    { sub: 'user', purpose: 'storage_object', key: 'assets/doc/a' },
    { expiresIn: -1 },
  );
  const guard = new AuthGuard(f.reflector as any, jwt, f.users as any);
  await expect(guard.canActivate(f.context as any)).rejects.toThrow('expired');
  expect(f.users.findById).not.toHaveBeenCalled();
});

it('rejects an issued object ticket for an administrator still using the historical credential', async () => {
  const f = fixture();
  f.users.findById.mockResolvedValueOnce({
    id: 'user',
    role: 'ADMIN',
    passwordHash: legacyAdminPasswordHash,
  } as any);
  await expect(f.guard.canActivate(f.context as any)).rejects.toThrow(
    'inactive',
  );
  expect(f.request.user).toBeUndefined();
});

it('resolves workspace access before applying an organization role', async () => {
  const f = fixture(false, '', undefined);
  f.jwt.verifyAsync.mockResolvedValue({ sub: 'user' } as any);
  const id = '00000000-0000-4000-8000-000000000002';
  const find = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({
    id,
    kind: 'ORGANIZATION',
    role: 'MEMBER',
    team: 'ops',
  });
  const workspaces = { find, ensurePersonal: vi.fn() };
  const guard = new AuthGuard(
    f.reflector as any,
    f.jwt as any,
    f.users as any,
    workspaces as any,
  );
  (f.request.headers as any)['x-workspace-id'] = id;
  await expect(guard.canActivate(f.context as any)).rejects.toMatchObject({
    status: 403,
  });
  expect(workspaces.ensurePersonal).not.toHaveBeenCalled();
  await expect(guard.canActivate(f.context as any)).resolves.toBe(true);
  expect(f.request.user).toMatchObject({
    role: 'MEMBER',
    team: 'ops',
    workspace: { id },
  });
  (f.request.headers as any)['x-workspace-id'] = 'malformed';
  await expect(guard.canActivate(f.context as any)).rejects.toMatchObject({
    status: 400,
  });
});
