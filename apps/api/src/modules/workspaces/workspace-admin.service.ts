import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class WorkspaceAdminService {
  constructor(private readonly db: DataSource) {}

  list(): Promise<{ id: string; name: string }[]> {
    return this.db.query(
      "SELECT id, name FROM kh_workspace WHERE kind = 'ORGANIZATION' ORDER BY name, id",
    );
  }

  async create(name: string, administrator: string) {
    return this.db.transaction(async (manager) => {
      const [owner] = await manager.query<{ id: string }[]>(
        'SELECT id FROM kh_user WHERE username = $1 AND active FOR SHARE',
        [administrator],
      );
      if (!owner)
        throw new NotFoundException('Administrator account not found');
      const [workspace] = await manager.query<{ id: string; name: string }[]>(
        `INSERT INTO kh_workspace (name, kind) VALUES ($1, 'ORGANIZATION') RETURNING id, name`,
        [name],
      );
      await manager.query(
        `INSERT INTO kh_workspace_member (workspace_id, user_id, role) VALUES ($1, $2, 'ADMIN')`,
        [workspace.id, owner.id],
      );
      return workspace;
    });
  }
}
