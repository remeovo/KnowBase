import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';

@Injectable()
export class EvaluationMaintainerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { user } = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    return (
      user?.workspace?.kind === 'ORGANIZATION' &&
      user.evaluationMaintainer === true
    );
  }
}
