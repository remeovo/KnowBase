import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { workspaceId } from '../workspaces/workspace-context';
import { UserRole } from '../users/entities/user.entity';
import type { TransferWikiOwnershipDto } from './wiki-ownership.dto';
import { WikiOwnershipStore, type WikiOwner } from './wiki-ownership.store';

@Injectable()
export class WikiOwnershipService {
  constructor(private readonly owners: WikiOwnershipStore) {}

  async get(pageId: string, operator: AuthUser): Promise<WikiOwner> {
    this.assertAdmin(operator);
    const owner = await this.owners.find(pageId, workspaceId(operator));
    if (!owner) throw new NotFoundException();
    return owner;
  }

  async transfer(
    pageId: string,
    input: TransferWikiOwnershipDto,
    operator: AuthUser,
  ) {
    this.assertAdmin(operator);
    const result = await this.owners.transfer(
      pageId,
      input.stateVersion,
      input.username,
      operator.id,
      workspaceId(operator),
    );
    switch (result.status) {
      case 'missing':
        throw new NotFoundException();
      case 'stale':
        throw new ConflictException('Wiki changed; reload before continuing');
      case 'ineligible':
        throw new BadRequestException('Select an active Wiki owner');
      case 'unchanged':
        throw new BadRequestException('Select a different Wiki owner');
      case 'transferred':
        return result;
    }
  }

  private assertAdmin(operator: AuthUser) {
    if (operator.role !== UserRole.ADMIN) throw new ForbiddenException();
  }
}
