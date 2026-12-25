import type { AuthUser } from '../auth/auth.types';
import type { UserRole } from '../users/entities/user.entity';

export const LEGACY_WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';

export interface WorkspaceContext {
  id: string;
  name: string;
  kind: 'PERSONAL' | 'ORGANIZATION';
  role: UserRole;
  team: string | null;
  evaluationMaintainer: boolean;
}

export function workspaceId(user: AuthUser): string {
  // Offline replay and direct internal callers use the original workspace.
  return user.workspace?.id ?? LEGACY_WORKSPACE_ID;
}

export function withWorkspace(
  user: AuthUser,
  workspace: WorkspaceContext,
): AuthUser {
  return {
    ...user,
    workspace,
    role: workspace.role,
    team: workspace.team,
    evaluationMaintainer:
      workspace.evaluationMaintainer ||
      (workspace.id === LEGACY_WORKSPACE_ID && user.superAdmin === true),
  };
}
