import type { DataSource } from 'typeorm';
import type { AuthUser } from '../auth/auth.types';
import type { DocumentAccessService } from '../authorization/document-access.service';
import type { Document } from '../documents/entities/document.entity';
import { UserRole } from '../users/entities/user.entity';
import { workspaceId } from '../workspaces/workspace-context';

export function wikiPageSourceScope(
  db: DataSource,
  access: DocumentAccessService,
  user: AuthUser,
) {
  const workspace = workspaceId(user);
  if (user.role === UserRole.ADMIN)
    return { clause: 'page.workspace_id = $1', params: [workspace] };
  const visibleDocument = db
    .createQueryBuilder()
    .select('document.id')
    .from<Document>('kh_document', 'document')
    .where('document.id = source.id')
    .andWhere("document.status = 'PUBLISHED'");
  access.applyVisibilityFilter(visibleDocument, user);
  const [sql, parameters] = visibleDocument.getQueryAndParameters();
  return {
    clause: `page.workspace_id = $${parameters.length + 1} AND page.author_id = $${parameters.length + 2} AND NOT EXISTS (
      SELECT 1 FROM unnest(review."sourceIds") source(id) WHERE NOT EXISTS (${sql})
    )`,
    params: [...parameters, workspace, user.id],
  };
}
