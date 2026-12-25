import { legacyAdminPasswordHash } from '../common/auth/legacy-admin';
import { Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare } from 'bcryptjs';
import { WorkspaceAccessStore } from '../workspaces/workspace-access.store';
import { withWorkspace } from '../workspaces/workspace-context';
import { LoginDto } from './dto/login.dto';
import { UserService } from '../users/user.service';
import { LoginProtectionService } from '../common/security/login-protection.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UserService,
    private readonly jwt: JwtService,
    private readonly loginProtection: LoginProtectionService,
    @Optional() private readonly workspaces?: WorkspaceAccessStore,
  ) {}

  async login(dto: LoginDto) {
    const user = await this.users.findByUsername(dto.username.trim());
    if (
      !user ||
      (user.role === 'ADMIN' && user.passwordHash === legacyAdminPasswordHash)
    )
      throw new UnauthorizedException('invalid username or password');

    const attempt = await this.loginProtection.reserve(user.id);
    if (!(await compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('invalid username or password');
    }

    await this.loginProtection.release(user.id, attempt);
    const actor = this.users.toAuthUser(user);
    await this.workspaces?.ensurePersonal(user.id);
    const workspace = await this.workspaces?.find(user.id);
    const authUser = workspace ? withWorkspace(actor, workspace) : actor;
    return {
      accessToken: await this.jwt.signAsync({ sub: authUser.id }),
      user: authUser,
    };
  }
}
