import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';
import { lockOrganizationAdmin } from '../../users/organization/organization-admin-write';
import type { GitHubMarkdownFile } from './github-markdown-client';

export interface GitHubSyncResult {
  commit: string;
  imported: number;
  updated: number;
  withdrawn: number;
  unchanged: number;
  conflicts: string[];
}
interface Source {
  workspace_id: string;
  repository: string;
  directory: string;
  lease: string;
  last_sync_at: Date | null;
  last_result: GitHubSyncResult | null;
  editable: boolean;
}
export interface GitHubFileLink {
  path: string;
  blob: string;
  document_id: string | null;
  content_id: string;
  removed: boolean;
}

@Injectable()
export class GitHubMarkdownSourceStore {
  constructor(private readonly db: DataSource) {}

  async read(workspace: string) {
    const [source] = await this.db.query<Source[]>(
      `SELECT s.repository,s.directory,s.last_sync_at,s.last_result,NOT EXISTS (
         SELECT 1 FROM kh_github_markdown_file f WHERE f.workspace_id=s.workspace_id
       ) AS editable FROM kh_github_markdown_source s WHERE s.workspace_id=$1`,
      [workspace],
    );
    return source
      ? {
          repository: source.repository,
          directory: source.directory,
          lastSyncAt: source.last_sync_at,
          lastResult: source.last_result,
          editable: source.editable,
        }
      : null;
  }

  async create(actor: AuthUser, repository: string, directory: string) {
    await this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      const [row] = await manager.query(
        `INSERT INTO kh_github_markdown_source (workspace_id,repository,directory) VALUES ($1,$2,$3)
         ON CONFLICT (workspace_id) DO UPDATE SET repository=EXCLUDED.repository,directory=EXCLUDED.directory,
           lease=NULL,lease_until=NULL,last_sync_at=NULL,last_result=NULL
         WHERE (kh_github_markdown_source.lease IS NULL OR kh_github_markdown_source.lease_until<clock_timestamp())
           AND NOT EXISTS (SELECT 1 FROM kh_github_markdown_file f WHERE f.workspace_id=$1) RETURNING workspace_id`,
        [workspace, repository, directory],
      );
      if (!row)
        throw new ConflictException(
          'GitHub source has synced documents or is already running',
        );
    });
  }

  begin(actor: AuthUser) {
    return this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      const [source] = await manager.query<Source[]>(
        `WITH claimed AS (
           UPDATE kh_github_markdown_source SET lease=$2,lease_until=clock_timestamp()+INTERVAL '3 minutes'
           WHERE workspace_id=$1 AND (lease IS NULL OR lease_until<clock_timestamp()) RETURNING *
         ) SELECT * FROM claimed`,
        [workspace, randomUUID()],
      );
      if (source) return source;
      const [existing] = await manager.query(
        'SELECT workspace_id FROM kh_github_markdown_source WHERE workspace_id=$1',
        [workspace],
      );
      if (!existing)
        throw new NotFoundException('GitHub Markdown source is missing');
      throw new ConflictException('GitHub synchronization is already running');
    });
  }

  files(workspace: string) {
    return this.db.query<GitHubFileLink[]>(
      `SELECT path,blob,document_id,content_id,removed FROM kh_github_markdown_file
       WHERE workspace_id=$1 ORDER BY path`,
      [workspace],
    );
  }

  async assertLease(manager: EntityManager, actor: AuthUser, lease: string) {
    const workspace = await lockOrganizationAdmin(manager, actor);
    const [source] = await manager.query(
      `SELECT workspace_id FROM kh_github_markdown_source WHERE workspace_id=$1 AND lease=$2
       AND lease_until>clock_timestamp() FOR UPDATE`,
      [workspace, lease],
    );
    if (!source)
      throw new ConflictException('GitHub synchronization lease expired');
    return workspace;
  }

  async remember(
    manager: EntityManager,
    workspace: string,
    file: GitHubMarkdownFile,
    id: string,
    contentId: string,
  ) {
    await manager.query(
      `INSERT INTO kh_github_markdown_file (workspace_id,path,blob,document_id,content_id)
       VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,path) DO UPDATE SET
         blob=EXCLUDED.blob,document_id=EXCLUDED.document_id,content_id=EXCLUDED.content_id,removed=false`,
      [workspace, file.path, file.blob, id, contentId],
    );
  }

  async markRemoved(
    manager: EntityManager,
    workspace: string,
    path: string,
    contentId?: string,
  ) {
    await manager.query(
      `UPDATE kh_github_markdown_file SET removed=true,content_id=COALESCE($3,content_id) WHERE workspace_id=$1 AND path=$2`,
      [workspace, path, contentId ?? null],
    );
  }

  async end(workspace: string, lease: string, result?: GitHubSyncResult) {
    await this.db.query(
      `UPDATE kh_github_markdown_source SET lease=NULL,lease_until=NULL,
       last_result=COALESCE($3,last_result),
       last_sync_at=CASE WHEN $3::jsonb IS NULL THEN last_sync_at ELSE clock_timestamp() END
       WHERE workspace_id=$1 AND lease=$2`,
      [workspace, lease, result ? JSON.stringify(result) : null],
    );
  }
}
