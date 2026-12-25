import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../auth/auth.types';
import { GitHubMarkdownClient } from './github-markdown-client';
import { GitHubMarkdownDocumentService } from './github-markdown-document.service';
import {
  GitHubMarkdownSourceStore,
  type GitHubSyncResult,
} from './github-markdown-source.store';

@Injectable()
export class GitHubMarkdownSyncService {
  private readonly logger = new Logger(GitHubMarkdownSyncService.name);

  constructor(
    private readonly github: GitHubMarkdownClient,
    private readonly sources: GitHubMarkdownSourceStore,
    private readonly documents: GitHubMarkdownDocumentService,
  ) {}

  async sync(actor: AuthUser) {
    const source = await this.sources.begin(actor);
    let finished: GitHubSyncResult | undefined;
    try {
      const signal = AbortSignal.timeout(35000);
      const snapshot = await this.github.snapshot(
        source.repository,
        source.directory,
        signal,
      );
      const links = await this.sources.files(source.workspace_id);
      const byPath = new Map(links.map((link) => [link.path, link]));
      const present = new Set(snapshot.files.map((file) => file.path));
      const changes = snapshot.files.filter((file) => {
        const link = byPath.get(file.path);
        return !link?.document_id || link.removed || link.blob !== file.blob;
      });
      const content = new Map<string, string>();
      for (const { blob } of changes) {
        if (!content.has(blob))
          content.set(
            blob,
            await this.github.markdown(source.repository, blob, signal),
          );
      }
      // Only a complete snapshot can withdraw documents. A partial listing or failed download cannot.
      const result: GitHubSyncResult = {
        commit: snapshot.commit,
        imported: 0,
        updated: 0,
        withdrawn: 0,
        unchanged: snapshot.files.length - changes.length,
        conflicts: [],
      };
      for (const file of links) {
        if (file.removed || present.has(file.path)) continue;
        await this.documents.withdraw(actor, source.lease, file);
        result.withdrawn++;
      }
      for (const file of changes) {
        try {
          const action = await this.documents.apply(
            actor,
            source.lease,
            file,
            content.get(file.blob)!,
            byPath.get(file.path),
          );
          result[action]++;
        } catch (error) {
          if (
            !(error instanceof ConflictException) ||
            (error.getResponse() as { code?: string }).code !==
              'GITHUB_DOCUMENT_REVIEW_PENDING'
          )
            throw error;
          result.conflicts.push(file.path);
        }
      }
      finished = result;
      return result;
    } finally {
      try {
        await this.sources.end(source.workspace_id, source.lease, finished);
      } catch (error) {
        if (finished) throw error;
        this.logger.warn(
          'Could not release the GitHub sync lease before expiry',
        );
      }
    }
  }
}
