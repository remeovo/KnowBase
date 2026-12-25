import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import type { AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { OrganizationAdminGuard } from '../../workspaces/organization-admin.guard';
import { workspaceId } from '../../workspaces/workspace-context';
import { GitHubMarkdownSourceStore } from './github-markdown-source.store';
import { GitHubMarkdownSyncService } from './github-markdown-sync.service';

export class CreateGitHubSourceDto {
  @IsString()
  @MaxLength(160)
  repository!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  directory?: string;
}

@Controller('organization/github-markdown')
@UseGuards(OrganizationAdminGuard)
export class GitHubMarkdownController {
  constructor(
    private readonly sources: GitHubMarkdownSourceStore,
    private readonly sync: GitHubMarkdownSyncService,
  ) {}

  @Get()
  async read(@CurrentUser() actor: AuthUser) {
    return { source: await this.sources.read(workspaceId(actor)) };
  }

  @Post()
  async create(
    @CurrentUser() actor: AuthUser,
    @Body() input: CreateGitHubSourceDto,
  ) {
    const repository = input.repository.trim().toLowerCase();
    const directory = input.directory?.trim() ?? '';
    const [, name] = repository.split('/');
    if (
      !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/.test(repository) ||
      name === '.' ||
      name === '..'
    )
      throw new BadRequestException(
        'Enter a GitHub repository as owner/repository',
      );
    if (
      directory &&
      (/[\\\u0000-\u001f]/.test(directory) ||
        directory
          .split('/')
          .some((part) => !part || part === '.' || part === '..'))
    )
      throw new BadRequestException('Enter a repository-relative directory');
    await this.sources.create(actor, repository, directory);
    return { source: await this.sources.read(workspaceId(actor)) };
  }

  @Post('sync')
  synchronize(@CurrentUser() actor: AuthUser) {
    return this.sync.sync(actor);
  }
}
