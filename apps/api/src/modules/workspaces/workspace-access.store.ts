import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  LEGACY_WORKSPACE_ID,
  type WorkspaceContext,
} from './workspace-context';

@Injectable()
export class WorkspaceAccessStore {
  constructor(private readonly db: DataSource) {}

  async ensurePersonal(userId: string) {
    await this.db.query(
      `INSERT INTO kh_workspace (name, kind, owner_id)
       VALUES ('我的空间', 'PERSONAL', $1) ON CONFLICT (owner_id) DO NOTHING`,
      [userId],
    );
  }

  list(userId: string): Promise<WorkspaceContext[]> {
    return this.db.query(
      `SELECT w.id, w.name, w.kind, COALESCE(m.role, 'ADMIN') AS role, m.team,
              COALESCE(m.evaluation_maintainer, false) AS "evaluationMaintainer"
       FROM kh_workspace w LEFT JOIN kh_workspace_member m ON m.workspace_id = w.id AND m.user_id = $1
       WHERE w.owner_id = $1 OR m.user_id IS NOT NULL ORDER BY w.kind DESC, w.name, w.id`,
      [userId],
    );
  }

  async find(
    userId: string,
    id?: string,
    manager: EntityManager = this.db.manager,
    lock = false,
  ) {
    if (id === undefined) {
      const legacy = await this.organization(
        userId,
        LEGACY_WORKSPACE_ID,
        manager,
        lock,
      );
      if (legacy) return legacy;
    } else {
      const organization = await this.organization(userId, id, manager, lock);
      if (organization) return organization;
    }
    const [personal] = await manager.query<WorkspaceContext[]>(
      `SELECT id, name, kind, 'ADMIN' AS role, NULL AS team, false AS "evaluationMaintainer"
       FROM kh_workspace WHERE owner_id = $1 AND ($2::uuid IS NULL OR id = $2)`,
      [userId, id ?? null],
    );
    return personal;
  }

  private async organization(
    userId: string,
    id: string,
    manager: EntityManager,
    lock: boolean,
  ) {
    const [membership] = await manager.query<WorkspaceContext[]>(
      `SELECT w.id, w.name, w.kind, m.role, m.team, m.evaluation_maintainer AS "evaluationMaintainer"
       FROM kh_workspace_member m JOIN kh_workspace w ON w.id = m.workspace_id
       WHERE m.user_id = $1 AND m.workspace_id = $2 AND w.kind = 'ORGANIZATION'
       ${lock ? 'FOR SHARE OF m' : ''}`,
      [userId, id],
    );
    return membership;
  }
}
