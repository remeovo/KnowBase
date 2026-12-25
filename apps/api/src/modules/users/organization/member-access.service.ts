import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';
import { lockOrganizationAdmin } from './organization-admin-write';
import type { UpdateMemberAccessDto } from './organization.dto';
import { TeamDirectoryService } from './team-directory.service';

const fields = `u.id, u.username, u.display_name AS "displayName", u.active, u.super_admin AS "superAdmin",
  m.role, m.team, m.evaluation_maintainer AS "evaluationMaintainer"`;

export interface OrganizationMember {
  id: string;
  username: string;
  displayName: string;
  active: boolean;
  superAdmin: boolean;
  role: 'ADMIN' | 'MEMBER';
  team: string | null;
  evaluationMaintainer: boolean;
}

@Injectable()
export class MemberAccessService {
  constructor(
    private readonly db: DataSource,
    private readonly teams: TeamDirectoryService,
  ) {}

  list(workspace: string): Promise<OrganizationMember[]> {
    return this.db.query(
      `SELECT ${fields} FROM kh_workspace_member m JOIN kh_user u ON u.id = m.user_id
       WHERE m.workspace_id = $1 ORDER BY u.username`,
      [workspace],
    );
  }

  async add(
    actor: AuthUser,
    username: string,
  ): Promise<OrganizationMember> {
    return this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      const [user] = await manager.query<{ id: string }[]>(
        'SELECT id FROM kh_user WHERE username = $1 AND active FOR SHARE',
        [username],
      );
      if (!user) throw new NotFoundException('Active account not found');
      const [added] = await manager.query<{ user_id: string }[]>(
        `INSERT INTO kh_workspace_member (workspace_id, user_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING user_id`,
        [workspace, user.id],
      );
      if (!added)
        throw new ConflictException('Account is already a member');
      return this.find(manager, workspace, user.id);
    });
  }

  async update(
    actor: AuthUser,
    id: string,
    { role, team, evaluationMaintainer }: UpdateMemberAccessDto,
  ) {
    if (
      role === undefined &&
      team === undefined &&
      evaluationMaintainer === undefined
    )
      throw new BadRequestException('No member access changes supplied');
    return this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      if (team != null)
        await this.teams.requireTeam(workspace, team, manager);
      if (role === 'MEMBER')
        await this.assertAdministratorRemains(manager, workspace, id);
      await manager.query(
        `UPDATE kh_workspace_member m SET role = COALESCE($3, m.role),
         team = CASE WHEN $4 THEN $5 ELSE m.team END,
         evaluation_maintainer = COALESCE($6, m.evaluation_maintainer)
         FROM kh_user u WHERE u.id = m.user_id AND u.active
         AND m.workspace_id = $1 AND m.user_id = $2`,
        [
          workspace,
          id,
          role ?? null,
          team !== undefined,
          team ?? null,
          evaluationMaintainer ?? null,
        ],
      );
      return this.find(manager, workspace, id);
    });
  }

  async remove(actor: AuthUser, id: string) {
    await this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      await this.assertAdministratorRemains(manager, workspace, id);
      const [removed] = await manager.query<{ user_id: string }[]>(
        `WITH deleted AS (DELETE FROM kh_workspace_member WHERE workspace_id = $1 AND user_id = $2 RETURNING user_id)
         SELECT user_id FROM deleted`,
        [workspace, id],
      );
      if (!removed)
        throw new NotFoundException('Organization member not found');
    });
  }

  private async find(
    manager: EntityManager,
    workspace: string,
    id: string,
  ): Promise<OrganizationMember> {
    const [member] = await manager.query<OrganizationMember[]>(
      `SELECT ${fields} FROM kh_workspace_member m JOIN kh_user u ON u.id = m.user_id
       WHERE m.workspace_id = $1 AND m.user_id = $2 AND u.active`,
      [workspace, id],
    );
    if (!member)
      throw new NotFoundException('Active organization member not found');
    return member;
  }

  private async assertAdministratorRemains(
    manager: EntityManager,
    workspace: string,
    id: string,
  ) {
    const [lastAdmin] = await manager.query(
      `SELECT 1 FROM kh_workspace_member m JOIN kh_user u ON u.id = m.user_id
       WHERE m.workspace_id = $1 AND m.user_id = $2 AND m.role = 'ADMIN' AND u.active
         AND NOT EXISTS (SELECT 1 FROM kh_workspace_member another JOIN kh_user a ON a.id = another.user_id
           WHERE another.workspace_id = $1 AND another.user_id <> $2 AND another.role = 'ADMIN' AND a.active)`,
      [workspace, id],
    );
    if (lastAdmin)
      throw new ConflictException(
        'Organization must retain an active administrator',
      );
  }
}
