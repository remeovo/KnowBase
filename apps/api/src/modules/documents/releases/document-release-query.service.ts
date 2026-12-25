import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';
import { DocumentAccessService } from '../../authorization/document-access.service';
import {
  DocumentReleaseStore,
  RELEASE_PIPELINES,
} from '../../indexing/document-release.store';
import { IndexBuildProgressStore } from '../../indexing/index-build-progress.store';
import { workspaceId } from '../../workspaces/workspace-context';
import { Document, DocumentStatus } from '../entities/document.entity';
import { DocumentContentStore } from '../document-content.store';

@Injectable()
export class DocumentReleaseQueryService {
  constructor(
    private readonly source: DataSource,
    private readonly access: DocumentAccessService,
    private readonly releases: DocumentReleaseStore,
    private readonly content: DocumentContentStore,
    private readonly progress: IndexBuildProgressStore,
  ) {}

  pending(user: AuthUser) {
    this.access.assertCanReview(user);
    return this.releases.pending(workspaceId(user));
  }

  async read(id: string, user: AuthUser) {
    const document = await this.source
      .getRepository(Document)
      .findOneBy({ id });
    if (!document) throw new NotFoundException('document not found');
    this.access.assertCanEdit(document, user);
    if (document.status !== DocumentStatus.PUBLISHED) return null;
    const release = await this.releases.find(id);
    if (release?.base_version !== document.version) return null;
    const body = await this.content.findByContentId(release.content_id);
    if (!body) throw new NotFoundException('revision content is missing');
    const attempts =
      release.state === 'BUILDING'
        ? await this.progress.latest(id, release.content_id)
        : [];
    return {
      contentId: release.content_id,
      baseVersion: release.base_version,
      version: release.base_version + 1,
      state: release.state,
      markdown: body.markdown,
      rejectionReason: release.rejection_reason,
      readyPipelines: RELEASE_PIPELINES.filter(
        (pipeline) => release[`${pipeline}_generation`],
      ),
      failedPipelines: attempts
        .filter(
          ({ state }) => state === 'failed' || state === 'activation_unknown',
        )
        .map(({ pipeline }) => pipeline),
    };
  }
}
