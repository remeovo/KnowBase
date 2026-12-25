import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Brackets, Repository } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { Document, DocumentStatus } from './entities/document.entity';
import { ListDocumentsDto } from './dto/list-documents.dto';
import { DocumentContentStore } from './document-content.store';
import { AuthUser } from '../auth/auth.types';
import { DocumentAccessService } from '../authorization/document-access.service';
import { ParseTaskStore } from './ingestion/parse-task.store';
import { ConfigService } from '@nestjs/config';
import type { PublishedDocumentVersion } from '../authorization/document-version-scope';

@Injectable()
export class DocumentQueryService {
  constructor(
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    private readonly contentStore: DocumentContentStore,
    @Optional() private readonly access?: DocumentAccessService,
    @Optional() private readonly parseTasks?: ParseTaskStore,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async findAll(query: ListDocumentsDto, user?: AuthUser) {
    const builder = this.documentRepository.createQueryBuilder('document');
    if (user) this.access?.applyVisibilityFilter(builder, user);

    if (query.keyword) {
      builder.andWhere(
        new Brackets((where) => {
          where
            .where('document.title ILIKE :keyword', {
              keyword: `%${query.keyword}%`,
            })
            .orWhere('document.fileName ILIKE :keyword', {
              keyword: `%${query.keyword}%`,
            });
        }),
      );
    }
    if (query.status) {
      builder.andWhere('document.status = :status', { status: query.status });
    }
    if (query.category) {
      builder.andWhere('document.category = :category', {
        category: query.category,
      });
    }

    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const [items, total] = await builder
      .orderBy('document.createdAt', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return {
      items: items.map((item) => this.toMetadata(item)),
      page,
      pageSize,
      total,
    };
  }

  async findOne(id: string, includeContent = false) {
    const document = await this.findEntity(id);
    const content = includeContent
      ? await this.contentStore.findByContentId(document.contentId)
      : undefined;

    return {
      ...this.toMetadata(document),
      content: content
        ? {
            contentId: content.contentId,
            markdown: content.markdown,
            parser: content.parser,
            warnings: content.warnings,
            version: content.version,
            assets: content.assets,
            characterCount: content.characterCount,
            quality: content.quality,
            provenance: content.provenance,
            tables: content.tables,
            evidenceManifest: content.evidenceManifest,
          }
        : undefined,
    };
  }

  async findOneForUser(id: string, user: AuthUser, includeContent = false) {
    const document = await this.findEntity(id);
    this.access?.assertCanView(document, user);
    const content = includeContent
      ? await this.contentStore.findByContentId(document.contentId)
      : undefined;
    const enabled = [true, 'true'].includes(
      this.config?.get('INGESTION_ASYNC_ENABLED', false) ?? false,
    );
    const canManage = user.role === 'ADMIN' || document.uploaderId === user.id;
    const task = enabled ? await this.parseTasks?.latest(id) : undefined;

    return {
      ...this.toMetadata(document),
      ingestion: enabled
        ? {
            canManage,
            task: task
              ? {
                  id: task.id,
                  hasDraft: canManage && task.state === 'needs_review',
                  state: task.state,
                  stage: task.stage,
                  attempts: task.attempts,
                  updatedAt: task.updated_at,
                }
              : null,
          }
        : undefined,
      content: content
        ? {
            contentId: content.contentId,
            markdown: content.markdown,
            parser: content.parser,
            warnings: content.warnings,
            version: content.version,
            assets: content.assets,
            characterCount: content.characterCount,
            quality: content.quality,
            provenance: content.provenance,
            tables: content.tables,
            evidenceManifest: content.evidenceManifest,
          }
        : undefined,
    };
  }

  async findVisiblePublishedIds(user: AuthUser): Promise<string[]> {
    const rows = await this.visiblePublishedQuery(user)
      .select('document.id', 'id')
      .getRawMany<{ id: string }>();
    return rows.map((row) => row.id);
  }

  async findVisiblePublishedScope(
    user: AuthUser,
  ): Promise<PublishedDocumentVersion[]> {
    if (!this.access) return [];
    return this.visiblePublishedQuery(user)
      .select('document.id', 'documentId')
      .addSelect('document.version', 'version')
      .getRawMany<PublishedDocumentVersion>();
  }

  async findPublishedByIds(
    ids: string[],
    user?: AuthUser,
  ): Promise<Document[]> {
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) return [];
    const builder = this.documentRepository
      .createQueryBuilder('document')
      .where('document.id IN (:...ids)', { ids: uniqueIds })
      .andWhere('document.status = :publishedStatus', {
        publishedStatus: DocumentStatus.PUBLISHED,
      });
    if (user) this.access?.applyVisibilityFilter(builder, user);
    return builder.getMany();
  }

  async findAuthorizedEntity(id: string, user: AuthUser): Promise<Document> {
    if (!this.access) throw new ForbiddenException();
    const document = await this.findEntity(id);
    this.access.assertCanView(document, user);
    return document;
  }

  async findEntity(id: string): Promise<Document> {
    const document = await this.documentRepository.findOne({ where: { id } });
    if (!document) {
      throw new NotFoundException('document not found');
    }
    return document;
  }

  private visiblePublishedQuery(user: AuthUser) {
    const builder = this.documentRepository
      .createQueryBuilder('document')
      .where('document.status = :publishedStatus', {
        publishedStatus: DocumentStatus.PUBLISHED,
      });
    this.access?.applyVisibilityFilter(builder, user);
    return builder;
  }

  private toMetadata(document: Document) {
    return {
      id: document.id,
      title: document.title,
      fileName: document.fileName,
      mimeType: document.mimeType,
      fileSize: Number(document.fileSize),
      storageKey: document.storageKey,
      contentId: document.contentId,
      uploaderId: document.uploaderId,
      category: document.category,
      team: document.team,
      tags: document.tags,
      status: document.status,
      ...(document.sourceWithdrawn ? { sourceWithdrawn: true } : {}),
      parseStatus: document.parseStatus,
      parseError: document.parseError,
      rejectionReason: document.rejectionReason,
      version: document.version,
      permissions: document.permissions,
      statistics: document.statistics,
      submittedAt: document.submittedAt,
      reviewedAt: document.reviewedAt,
      reviewedBy: document.reviewedBy,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
    };
  }
}
