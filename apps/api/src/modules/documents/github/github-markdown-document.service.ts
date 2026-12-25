import { ConflictException, Injectable } from '@nestjs/common';
import { basename, extname } from 'node:path';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';
import {
  DocumentAccessService,
  DocumentVisibility,
} from '../../authorization/document-access.service';
import { DocumentReleaseStore } from '../../indexing/document-release.store';
import { DocumentCommandService } from '../document-command.service';
import { markPendingReview } from '../document-review-state';
import { DocumentRevisionService } from '../document-revision.service';
import { Document, DocumentStatus } from '../entities/document.entity';
import { ParseTaskStore } from '../ingestion/parse-task.store';
import { DocumentReleaseService } from '../releases/document-release.service';
import type { GitHubMarkdownFile } from './github-markdown-client';
import {
  GitHubMarkdownSourceStore,
  type GitHubFileLink,
} from './github-markdown-source.store';

@Injectable()
export class GitHubMarkdownDocumentService {
  constructor(
    private readonly db: DataSource,
    private readonly documents: DocumentCommandService,
    private readonly revisions: DocumentRevisionService,
    private readonly releases: DocumentReleaseService,
    private readonly candidates: DocumentReleaseStore,
    private readonly store: GitHubMarkdownSourceStore,
    private readonly access: DocumentAccessService,
    private readonly parses: ParseTaskStore,
  ) {}

  async apply(
    actor: AuthUser,
    lease: string,
    file: GitHubMarkdownFile,
    markdown: string,
    previous?: GitHubFileLink,
  ) {
    const current = previous?.document_id
      ? await this.db
          .getRepository(Document)
          .findOneBy({ id: previous.document_id })
      : null;
    const remember = async (
      manager: EntityManager,
      id: string,
      contentId: string,
    ) => {
      const workspace = await this.store.assertLease(manager, actor, lease);
      await this.store.remember(manager, workspace, file, id, contentId);
    };
    if (!current || !previous) {
      const name = basename(file.path).slice(-512);
      const buffer = Buffer.from(markdown);
      const upload = {
        originalname: name,
        mimetype: 'text/markdown',
        buffer,
        size: buffer.length,
      } as Express.Multer.File;
      await this.documents.create(
        upload,
        {
          title:
            basename(name, extname(name)).slice(0, 255) || name.slice(0, 255),
          markdown,
          visibility: DocumentVisibility.PUBLIC,
        },
        actor,
        (document) =>
          this.db.transaction(async (manager) => {
            markPendingReview(document);
            await manager.save(Document, document);
            await remember(manager, document.id, document.contentId);
          }),
      );
      return 'imported';
    }
    this.access.assertInWorkspace(current, actor);
    if (current.status === DocumentStatus.PUBLISHED) {
      const candidate = await this.candidates.find(current.id);
      if (
        candidate &&
        (candidate.content_id !== previous.content_id ||
          !['DRAFT', 'REJECTED'].includes(candidate.state))
      )
        throw this.edited();
      await this.releases.save(
        current.id,
        {
          markdown,
          baseVersion: current.version,
          contentId: candidate?.content_id,
        },
        actor,
        (manager, contentId) => remember(manager, current.id, contentId),
      );
    } else {
      // A reviewer may already be reading this submission. Keep it stable until they decide.
      if (
        current.status === DocumentStatus.PENDING_REVIEW ||
        current.contentId !== previous.content_id
      )
        throw this.edited();
      await this.revisions.updateContent(current.id, { markdown }, actor, {
        version: current.version,
        record: (manager, document) =>
          remember(manager, document.id, document.contentId),
      });
    }
    return 'updated';
  }

  withdraw(actor: AuthUser, lease: string, file: GitHubFileLink) {
    return this.db.transaction(async (manager) => {
      const document = file.document_id
        ? await manager.findOne(Document, {
            where: { id: file.document_id },
            lock: { mode: 'pessimistic_write' },
          })
        : null;
      const workspace = await this.store.assertLease(manager, actor, lease);
      if (document) {
        this.access.assertInWorkspace(document, actor);
        await this.candidates.discard(manager, document.id);
        await this.parses.invalidate(manager, document.id);
        document.sourceWithdrawn = true;
        document.status = DocumentStatus.DRAFT;
        document.version++;
        document.rejectionReason = null;
        document.submittedAt = null;
        document.reviewedAt = null;
        document.reviewedBy = null;
        await manager.save(Document, document);
      }
      await this.store.markRemoved(
        manager,
        workspace,
        file.path,
        document?.contentId,
      );
    });
  }

  private edited() {
    return new ConflictException({
      code: 'GITHUB_DOCUMENT_REVIEW_PENDING',
      message: 'Document has local changes or is awaiting review',
    });
  }
}
