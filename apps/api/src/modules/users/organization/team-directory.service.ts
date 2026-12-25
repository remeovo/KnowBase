import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';
import { lockOrganizationAdmin } from './organization-admin-write';

export interface Team {
  name: string;
}

@Injectable()
export class TeamDirectoryService {
  constructor(private readonly db: DataSource) {}

  list(workspaceId: string) {
    return this.db.query<Team[]>(
      'SELECT name FROM kh_workspace_team WHERE workspace_id = $1 ORDER BY name',
      [workspaceId],
    );
  }

  create(actor: AuthUser, name: string) {
    return this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      const [team] = await manager.query<Team[]>(
        `WITH created AS (
           INSERT INTO kh_workspace_team (workspace_id, name) VALUES ($1, $2)
           ON CONFLICT (workspace_id, name) DO NOTHING RETURNING name
         ) SELECT name FROM created`,
        [workspace, name],
      );
      if (!team) throw new ConflictException('Team name already exists');
      return team;
    });
  }

  async requireTeam(
    workspaceId: string,
    name: string,
    manager: EntityManager,
  ) {
    const [team] = await manager.query<Team[]>(
      'SELECT name FROM kh_workspace_team WHERE workspace_id = $1 AND name = $2',
      [workspaceId, name],
    );
    if (!team) throw new BadRequestException('Select a registered team');
  }
}
