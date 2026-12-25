import { legacyAdminPasswordHash } from './legacy-admin';
import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC_KEY, STORAGE_TICKET_KEY } from './auth.decorators';
import { UserService } from '../../users/user.service';
import { AuthUser } from '../../auth/auth.types';
import { isUUID } from 'class-validator';
import type { Request } from 'express';
import { WorkspaceAccessStore } from '../../workspaces/workspace-access.store';
import { withWorkspace } from '../../workspaces/workspace-context';

interface TokenPayload {
  sub?: string;
  purpose?: string;
  key?: string;
  workspaceId?: string;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly users: UserService,
    @Optional() private readonly workspaces?: WorkspaceAccessStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthUser }>();
    request.res?.setHeader('Cache-Control', 'private, no-store');
    const allowsTicket = this.reflector.get<boolean>(
      STORAGE_TICKET_KEY,
      context.getHandler(),
    );
    const ticket =
      allowsTicket && typeof request.query?.ticket === 'string'
        ? request.query.ticket
        : undefined;
    const token =
      ticket || request.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) throw new UnauthorizedException('authentication required');

    let payload: TokenPayload;
    try {
      payload = await this.jwt.verifyAsync<TokenPayload>(token);
    } catch {
      throw new UnauthorizedException('invalid or expired token');
    }
    if (!payload?.sub || typeof payload.sub !== 'string')
      throw new UnauthorizedException('invalid or expired token');
    if (
      ticket
        ? payload.purpose !== 'storage_object' ||
          payload.key !== request.query?.key
        : payload.purpose !== undefined
    )
      throw new UnauthorizedException('invalid token scope');

    const user = await this.findCurrentUser(payload.sub);
    if (
      !user ||
      (user.role === 'ADMIN' && user.passwordHash === legacyAdminPasswordHash)
    )
      throw new UnauthorizedException('user is inactive or not found');
    const actor = this.users.toAuthUser(user);
    request.user = this.workspaces
      ? await this.resolveWorkspace(
          actor,
          request.headers['x-workspace-id'],
          ticket ? payload : undefined,
        )
      : actor;
    return true;
  }

  private async resolveWorkspace(
    actor: AuthUser,
    header: string | string[] | undefined,
    ticket?: TokenPayload,
  ) {
    if (ticket && !ticket.workspaceId)
      throw new UnauthorizedException('storage ticket has no workspace');
    if (header !== undefined && (typeof header !== 'string' || !isUUID(header)))
      throw new BadRequestException('invalid workspace');
    if (ticket && header && ticket.workspaceId !== header.toLowerCase())
      throw new ForbiddenException(
        'storage ticket belongs to a different workspace',
      );
    const id =
      ticket?.workspaceId ??
      (typeof header === 'string' ? header.toLowerCase() : undefined);
    let workspace;
    try {
      workspace = await this.workspaces!.find(actor.id, id);
      if (!id && !workspace) {
        await this.workspaces!.ensurePersonal(actor.id);
        workspace = await this.workspaces!.find(actor.id);
      }
    } catch (cause) {
      throw new ServiceUnavailableException(
        'Unable to verify workspace access',
        { cause },
      );
    }
    if (!workspace)
      throw new ForbiddenException({
        code: 'WORKSPACE_ACCESS_DENIED',
        message: 'workspace is not accessible',
      });
    return withWorkspace(actor, workspace);
  }

  private async findCurrentUser(id: string) {
    try {
      return await this.users.findById(id);
    } catch (cause) {
      throw new ServiceUnavailableException(
        'Unable to verify the account at this time',
        { cause },
      );
    }
  }
}
