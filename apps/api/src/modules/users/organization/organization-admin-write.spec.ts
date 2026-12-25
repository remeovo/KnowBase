import { expect, it, vi } from 'vitest';
import type { EntityManager } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';
import type { UserRole } from '../entities/user.entity';
import { lockOrganizationAdmin } from './organization-admin-write';

const actor: AuthUser = {
  id: 'user',
  username: 'admin',
  displayName: 'Admin',
  role: 'ADMIN' as UserRole,
  team: null,
  workspace: {
    id: 'organization',
    name: 'Organization',
    kind: 'ORGANIZATION',
    role: 'ADMIN' as UserRole,
    team: null,
    evaluationMaintainer: false,
  },
};

it('authorizes an active administrator in the selected organization', async () => {
  const query = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{}]);
  await expect(
    lockOrganizationAdmin({ query } as unknown as EntityManager, actor),
  ).resolves.toBe('organization');
  expect(query).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining('FOR NO KEY UPDATE'),
    ['organization'],
  );
  expect(query).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining("m.role = 'ADMIN' AND u.active"),
    ['organization', 'user'],
  );
});

it('checks the current role after the workspace lock is available', async () => {
  let releaseLock!: () => void;
  const lock = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  const query = vi.fn().mockReturnValueOnce(lock).mockResolvedValueOnce([]);
  const result = lockOrganizationAdmin(
    { query } as unknown as EntityManager,
    actor,
  );
  const rejected = expect(result).rejects.toMatchObject({ status: 403 });
  expect(query).toHaveBeenCalledOnce();
  releaseLock();
  await rejected;
  expect(query).toHaveBeenCalledTimes(2);
});

it('rejects personal and missing workspaces before opening database queries', async () => {
  const query = vi.fn();
  const manager = { query } as unknown as EntityManager;
  await expect(
    lockOrganizationAdmin(manager, { ...actor, workspace: undefined }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    lockOrganizationAdmin(manager, {
      ...actor,
      workspace: { ...actor.workspace!, kind: 'PERSONAL' },
    }),
  ).rejects.toMatchObject({ status: 403 });
  expect(query).not.toHaveBeenCalled();
});
