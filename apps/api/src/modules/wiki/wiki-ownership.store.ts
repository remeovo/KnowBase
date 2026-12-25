import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { LEGACY_WORKSPACE_ID } from '../workspaces/workspace-context';

export interface WikiOwner {
  stateVersion: number;
  username: string;
  displayName: string;
  active: boolean;
}

@Injectable()
export class WikiOwnershipStore {
  constructor(private readonly db: DataSource) {}

  async find(
    pageId: string,
    workspace = LEGACY_WORKSPACE_ID,
  ): Promise<WikiOwner | undefined> {
    const [owner]: WikiOwner[] = await this.db.query(
      `SELECT page.state_version AS "stateVersion", owner.username,
        owner.display_name AS "displayName", owner.active
       FROM kh_wiki_page page JOIN kh_user owner ON owner.id = page.author_id
       WHERE page.id = $1 AND page.workspace_id = $2`,
      [pageId, workspace],
    );
    return owner;
  }

  async transfer(
    pageId: string,
    stateVersion: number,
    username: string,
    operatorId: string,
    workspace = LEGACY_WORKSPACE_ID,
  ) {
    return this.db.transaction(async (tx) => {
      const [page]: { ownerId: string; stateVersion: number }[] =
        await tx.query(
          `SELECT author_id AS "ownerId", state_version AS "stateVersion"
         FROM kh_wiki_page WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
          [pageId, workspace],
        );
      if (!page) return { status: 'missing' } as const;
      if (page.stateVersion !== stateVersion)
        return { status: 'stale' } as const;

      const [recipient]: { id: string }[] = await tx.query(
        `SELECT id FROM kh_user WHERE username = $1 AND active AND (
           EXISTS (SELECT 1 FROM kh_workspace_member member WHERE member.workspace_id = $2 AND member.user_id = kh_user.id FOR SHARE)
           OR EXISTS (SELECT 1 FROM kh_workspace space WHERE space.id = $2 AND space.owner_id = kh_user.id)
         ) FOR SHARE`,
        [username, workspace],
      );
      if (!recipient) return { status: 'ineligible' } as const;
      if (recipient.id === page.ownerId)
        return { status: 'unchanged' } as const;

      const nextStateVersion = page.stateVersion + 1;
      await tx.query(
        'UPDATE kh_wiki_page SET author_id = $2, state_version = $3 WHERE id = $1',
        [pageId, recipient.id, nextStateVersion],
      );
      await tx.query(
        `INSERT INTO kh_wiki_ownership_transfer
          (page_id, state_version, previous_owner_id, next_owner_id, operator_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [pageId, nextStateVersion, page.ownerId, recipient.id, operatorId],
      );
      return { status: 'transferred', stateVersion: nextStateVersion } as const;
    });
  }
}
