import { WikiReleaseImpactStore } from '../../wiki/wiki-release-impact.store';
import { workspaceId } from '../../workspaces/workspace-context';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';
import { DocumentAccessService } from '../../authorization/document-access.service';
import {
  DocumentReleaseStore,
  releaseTarget,
} from '../../indexing/document-release.store';
import { DocumentContentStore } from '../document-content.store';
import { DocumentPipelinePublisher } from '../document-pipeline.publisher';
import { Document, DocumentStatus } from '../entities/document.entity';
import { ParseTaskStore } from '../ingestion/parse-task.store';
import type {
  ReviewDocumentReleaseDto,
  SaveDocumentReleaseDto,
} from './document-release.dto';

@Injectable()
export class DocumentReleaseService {
  constructor(
    private readonly source: DataSource,
    private readonly access: DocumentAccessService,
    private readonly releases: DocumentReleaseStore,
    private readonly content: DocumentContentStore,
    private readonly publisher: DocumentPipelinePublisher,
    private readonly parseTasks: ParseTaskStore,
    private readonly wikiImpact: WikiReleaseImpactStore,
  ) {}

  async save(
    id: string,
    input: SaveDocumentReleaseDto,
    user: AuthUser,
    recordSubmission?: (
      manager: EntityManager,
      contentId: string,
    ) => Promise<void>,
  ) {
    if (!input.markdown.trim())
      throw new BadRequestException('revision content is required');
    const contentId = randomUUID();
    let bodyWriteStarted = false;
    let writesFinished = false;
    let obsoleteDraft: string | undefined;
    try {
      await this.source.transaction(async (manager) => {
        const document = await this.lock(manager, id, user);
        if (document.version !== input.baseVersion) throw this.changed();
        const release = await this.releases.find(id, manager);
        if (
          release?.content_id !== (input.contentId ?? undefined) ||
          (release && !['DRAFT', 'REJECTED'].includes(release.state))
        )
          throw this.changed();

        bodyWriteStarted = true;
        await this.content.create({
          documentId: id,
          contentId,
          version: document.version + 1,
          markdown: input.markdown,
          parser: 'manual-markdown',
          warnings: [],
          assets: [],
        });
        if (release) {
          obsoleteDraft = release.content_id;
          await this.releases.remove(manager, id);
        }
        await this.releases.insertDraft(manager, document, contentId);
        if (recordSubmission) {
          await this.releases.submit(manager, id);
          await recordSubmission(manager, contentId);
        }
        writesFinished = true;
      });
    } catch (error) {
      // Once COMMIT could have been sent, the body may already be referenced.
      if (bodyWriteStarted && !writesFinished)
        await this.content.deleteByContentId(contentId).catch(() => undefined);
      throw error;
    }
    if (obsoleteDraft)
      await this.content
        .deleteByContentId(obsoleteDraft)
        .catch(() => undefined);
    return { contentId, version: input.baseVersion + 1 };
  }

  submit(id: string, contentId: string, user: AuthUser) {
    return this.source.transaction(async (manager) => {
      const document = await this.lock(manager, id, user);
      const release = await this.requireRelease(manager, document, contentId);
      if (!['DRAFT', 'REJECTED'].includes(release.state)) throw this.changed();
      await this.releases.submit(manager, id);
    });
  }

  review(id: string, input: ReviewDocumentReleaseDto, user: AuthUser) {
    this.access.assertCanReview(user);
    const selections = input.wikiDrafts ?? [];
    if (!input.approved && selections.length)
      throw new BadRequestException('Wiki drafts require release approval');
    const reason = input.approved ? null : (input.reason?.trim() ?? '');
    if (reason === '')
      throw new BadRequestException(
        'reason is required when rejecting a document',
      );
    return this.source.transaction(async (manager) => {
      const document = await this.lock(manager, id, user);
      const release = await this.requireRelease(
        manager,
        document,
        input.contentId,
      );
      if (release.state !== 'PENDING_REVIEW') throw this.changed();
      if (
        selections.length &&
        !(await this.wikiImpact.selectedAreCurrent(
          manager,
          {
            documentId: id,
            workspaceId: workspaceId(user),
            version: document.version,
            contentId: document.contentId,
          },
          selections,
        ))
      )
        throw this.changed();
      await this.releases.review(manager, id, user.id, reason, selections);
      if (input.approved)
        await this.publisher.publishRevision(
          releaseTarget(document, release),
          manager,
        );
    });
  }

  retry(id: string, contentId: string, user: AuthUser) {
    this.access.assertCanReview(user);
    return this.source.transaction(async (manager) => {
      const document = await this.lock(manager, id, user);
      const release = await this.requireRelease(manager, document, contentId);
      if (release.state !== 'BUILDING') throw this.changed();
      await this.publisher.publishRevision(
        releaseTarget(document, release),
        manager,
      );
    });
  }

  async discard(id: string, contentId: string, user: AuthUser) {
    const canRemoveBody = await this.source.transaction(async (manager) => {
      const document = await this.lock(manager, id, user);
      const release = await this.requireRelease(manager, document, contentId);
      if (release.state === 'BUILDING') this.access.assertCanReview(user);
      await this.releases.discard(manager, id);
      return release.state !== 'BUILDING';
    });
    // A queued worker may still hold the approved body. Document deletion owns that cleanup.
    if (canRemoveBody)
      await this.content.deleteByContentId(contentId).catch(() => undefined);
  }

  withdraw(id: string, version: number, user: AuthUser) {
    this.access.assertCanReview(user);
    return this.source.transaction(async (manager) => {
      const document = await this.lock(manager, id, user);
      if (document.version !== version) throw this.changed();
      await this.releases.discard(manager, id);
      await this.parseTasks.invalidate(manager, id);
      document.status = DocumentStatus.DRAFT;
      document.version++;
      document.submittedAt = null;
      document.reviewedAt = null;
      document.reviewedBy = null;
      await manager.save(Document, document);
    });
  }

  private async lock(manager: EntityManager, id: string, user: AuthUser) {
    const document = await manager.findOne(Document, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!document) throw new NotFoundException('document not found');
    this.access.assertCanEdit(document, user);
    if (document.status !== DocumentStatus.PUBLISHED) throw this.changed();
    return document;
  }

  private async requireRelease(
    manager: EntityManager,
    document: Document,
    contentId: string,
  ) {
    const release = await this.releases.find(document.id, manager);
    if (
      !release ||
      release.base_version !== document.version ||
      release.content_id !== contentId
    )
      throw this.changed();
    return release;
  }

  private changed() {
    return new ConflictException(
      'document release changed; reload and try again',
    );
  }
}
