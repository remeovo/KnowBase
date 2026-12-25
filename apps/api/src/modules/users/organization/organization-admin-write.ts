import { ForbiddenException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';

export async function lockOrganizationAdmin(
  manager: EntityManager,
  actor: AuthUser,
): Promise<string> {
  if (actor.workspace?.kind !== 'ORGANIZATION')
    throw new ForbiddenException(
      'Organization administrator access required',
    );
  const workspace = actor.workspace.id;

  // Serialize organization writes so a queued request sees any committed role change.
  await manager.query(
    'SELECT id FROM kh_workspace WHERE id = $1 FOR NO KEY UPDATE',
    [workspace],
  );
  const [admin] = await manager.query(
    `SELECT 1 FROM kh_workspace_member m JOIN kh_user u ON u.id = m.user_id
     WHERE m.workspace_id = $1 AND m.user_id = $2 AND m.role = 'ADMIN' AND u.active
     FOR SHARE OF u`,
    [workspace, actor.id],
  );
  if (!admin)
    throw new ForbiddenException(
      'Organization administrator access required',
    );
  return workspace;
}
