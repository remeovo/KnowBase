import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { hash } from 'bcryptjs';
import { DataSource, QueryFailedError } from 'typeorm';
import type { AuthUser } from '../auth/auth.types';
import { workspaceId } from '../workspaces/workspace-context';
import { lockOrganizationAdmin } from './organization/organization-admin-write';
import { TeamDirectoryService } from './organization/team-directory.service';
import { CreateUserDto } from './dto/create-user.dto';
import { User, UserRole } from './entities/user.entity';

@Injectable()
export class UserAdminService {
  constructor(
    private readonly db: DataSource,
    private readonly teams: TeamDirectoryService,
  ) {}

  async create(actor: AuthUser, dto: CreateUserDto) {
    const username = dto.username.trim();
    const displayName = dto.displayName.trim();
    const team = dto.team?.trim() ? dto.team : null;
    const role = dto.role ?? UserRole.MEMBER;
    if (
      !username ||
      !displayName ||
      [username, displayName, dto.email, team].some((value) =>
        value?.includes('\u0000'),
      ) ||
      Buffer.byteLength(dto.password, 'utf8') > 72
    )
      throw new BadRequestException(
        'Invalid account name or password length',
      );
    const passwordHash = await hash(dto.password, 10);
    try {
      return await this.db.transaction(async (manager) => {
        const workspace = await lockOrganizationAdmin(manager, actor);
        if (team) await this.teams.requireTeam(workspace, team, manager);
        const user = await manager.save(User, {
          username,
          displayName,
          email: dto.email?.trim() || null,
          passwordHash,
          role: UserRole.MEMBER,
          active: true,
        });
        await manager.query(
          `INSERT INTO kh_workspace_member (workspace_id, user_id, role, team) VALUES ($1, $2, $3, $4)`,
          [workspace, user.id, role, team],
        );
        return this.toPublicUser({ ...user, role, team });
      });
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        error.driverError.code === '23505'
      )
        throw new ConflictException('Username or email already exists');
      throw error;
    }
  }

  list(actor: AuthUser) {
    return this.db.query(
      `SELECT u.id, u.username, u.display_name AS "displayName", u.email, u.active, u.created_at AS "createdAt", m.role, m.team
       FROM kh_user u JOIN kh_workspace_member m ON m.user_id = u.id
       WHERE m.workspace_id = $1 ORDER BY u.created_at`,
      [workspaceId(actor)],
    );
  }

  private toPublicUser(user: User) {
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      email: user.email,
      role: user.role,
      team: user.team,
      active: user.active,
      createdAt: user.createdAt,
    };
  }
}
