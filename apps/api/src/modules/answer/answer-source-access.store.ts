import { Injectable, Optional } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuthUser } from '../auth/auth.types';
import { DocumentAccessService } from '../authorization/document-access.service';
import {
  Document,
  DocumentStatus,
} from '../documents/entities/document.entity';
import { WorkspaceAccessStore } from '../workspaces/workspace-access.store';
import { withWorkspace } from '../workspaces/workspace-context';
import { User } from '../users/entities/user.entity';
import { AnswerFailure } from './answer-failure';
import type { SourceIndexRevision } from '../search/hybrid-search.service';

export interface AnswerSourceRevision {
  documentId: string;
  version: number;
  indexes?: Array<Pick<SourceIndexRevision, 'pipeline' | 'generation'>>;
}

@Injectable()
export class AnswerSourceAccessStore {
  constructor(
    private readonly source: DataSource,
    private readonly access: DocumentAccessService,
    @Optional() private readonly workspaces?: WorkspaceAccessStore,
  ) {}

  async validate(
    revisions: AnswerSourceRevision[],
    user?: AuthUser,
  ): Promise<void> {
    if (!revisions.length && !user?.workspace) return;
    await this.check(this.source.manager, revisions, user, false);
  }

  async publish(
    revisions: AnswerSourceRevision[],
    user: AuthUser | undefined,
    send: () => void,
  ): Promise<void> {
    if (!revisions.length && !user?.workspace) {
      send();
      return;
    }
    await this.source.transaction(async (manager) => {
      // Never hold locks while generating or waiting for network delivery.
      // Document revision/deletion already take FOR UPDATE on these same rows.
      await manager.query("SET LOCAL lock_timeout = '1000ms'");
      await manager.query("SET LOCAL statement_timeout = '1500ms'");
      await this.check(manager, revisions, user, true);
      send();
    });
  }

  private async check(
    manager: EntityManager,
    revisions: AnswerSourceRevision[],
    user: AuthUser | undefined,
    lock: boolean,
  ): Promise<void> {
    const changed = () =>
      new AnswerFailure(
        'ANSWER_SOURCE_CHANGED',
        'Answer sources are no longer available',
      );
    if (!user) throw changed();
    const currentUser = await manager.findOne(User, {
      where: { id: user.id },
      ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
    });
    if (!currentUser?.active) throw changed();
    let actor: AuthUser = currentUser;
    if (user.workspace) {
      const membership = await this.workspaces?.find(
        user.id,
        user.workspace.id,
        manager,
        lock,
      );
      if (!membership) throw changed();
      actor = withWorkspace(actor, membership);
    }
    if (!revisions.length) return;
    const documents = await manager.find(Document, {
      where: { id: In(revisions.map((item) => item.documentId)) },
      order: { id: 'ASC' },
      ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
    });
    const byId = new Map(documents.map((item) => [item.id, item]));
    for (const revision of revisions) {
      const document = byId.get(revision.documentId);
      if (
        !document ||
        document.status !== DocumentStatus.PUBLISHED ||
        document.version !== revision.version ||
        !this.access.canView(document, actor)
      )
        throw changed();
    }
    const indexes = revisions.flatMap((revision) =>
      (revision.indexes ?? []).map((index) => ({
        documentId: revision.documentId,
        version: revision.version,
        ...index,
      })),
    );
    if (indexes.length) {
      const [result] = await manager.query(
        `SELECT count(*)::int AS total FROM jsonb_to_recordset($1::jsonb)
           AS expected("documentId" uuid, version int, pipeline text, generation uuid)
         JOIN kh_index_head head ON head.document_id = expected."documentId"
          AND head.version = expected.version AND head.pipeline = expected.pipeline
          AND head.generation = expected.generation AND NOT head.deleted`,
        [JSON.stringify(indexes)],
      );
      if (result?.total !== indexes.length) throw changed();
    }
  }
}
