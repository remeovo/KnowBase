import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { MemberAccessService } from '../users/organization/member-access.service';
import { workspaceId } from '../workspaces/workspace-context';

@Injectable()
export class EvaluationGrantsService {
  constructor(private readonly access: MemberAccessService) {}

  async list(user: AuthUser) {
    const members = await this.access.list(workspaceId(user));
    return members
      .filter((member) => member.active)
      .map(({ id, username, displayName, role, evaluationMaintainer }) => ({
        id,
        username,
        displayName,
        role,
        evaluationMaintainer,
      }));
  }

  async set(user: AuthUser, id: string, enabled: boolean) {
    const { evaluationMaintainer } = await this.access.update(user, id, {
      evaluationMaintainer: enabled,
    });
    return { id, evaluationMaintainer };
  }
}
