import { describe, expect, it, vi } from 'vitest';
vi.mock('../documents/entities/document.entity', () => ({
  Document: class Document {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED', DRAFT: 'DRAFT' },
}));
vi.mock('../users/entities/user.entity', () => ({
  User: class User {},
  UserRole: { MEMBER: 'MEMBER', ADMIN: 'ADMIN' },
}));
import { AnswerSourceAccessStore } from './answer-source-access.store';
import { DocumentAccessService } from '../authorization/document-access.service';
import {
  Document,
  DocumentStatus,
} from '../documents/entities/document.entity';
import { User, UserRole } from '../users/entities/user.entity';

function fixture() {
  const user = {
    id: 'reader',
    role: UserRole.MEMBER,
    team: 'A',
    active: true,
  } as User;
  const document = {
    id: 'doc',
    version: 1,
    status: DocumentStatus.PUBLISHED,
    uploaderId: 'owner',
    team: 'A',
    permissions: { visibility: 'PUBLIC' },
  } as Document;
  const manager = {
    findOne: vi.fn().mockImplementation(async () => user),
    find: vi.fn().mockImplementation(async () => [document]),
    query: vi.fn(),
  };
  const source = {
    manager,
    transaction: vi.fn().mockImplementation((work) => work(manager)),
  };
  const store = new AnswerSourceAccessStore(
    source as any,
    new DocumentAccessService({} as any),
  );
  return {
    user,
    document,
    manager,
    source,
    store,
    revisions: [{ documentId: 'doc', version: 1 }],
  };
}

describe('answer source authorization store', () => {
  it('allows current public, team, explicit user, owner and administrator access', async () => {
    const f = fixture();
    await f.store.validate(f.revisions, f.user);
    f.document.permissions = { visibility: 'TEAM', teams: ['A'] };
    await f.store.validate(f.revisions, f.user);
    f.document.permissions = {
      visibility: 'PRIVATE',
      userIds: ['reader'],
    };
    await f.store.validate(f.revisions, f.user);
    f.document.permissions = { visibility: 'PRIVATE' };
    f.document.uploaderId = 'reader';
    await f.store.validate(f.revisions, f.user);
    f.document.uploaderId = 'other';
    f.user.role = UserRole.ADMIN;
    await f.store.validate(f.revisions, f.user);
  });

  it.each([
    'revoke',
    'delete',
    'version',
    'draft',
    'team',
    'disabled',
    'missing-user',
    'anonymous',
  ])('blocks %s before sending', async (change) => {
    const f = fixture();
    if (change === 'revoke')
      f.document.permissions = { visibility: 'PRIVATE' };
    if (change === 'delete') f.manager.find.mockResolvedValue([]);
    if (change === 'version') f.document.version++;
    if (change === 'draft') f.document.status = DocumentStatus.DRAFT;
    if (change === 'team') {
      f.document.permissions = { visibility: 'TEAM' };
      f.user.team = 'B';
    }
    if (change === 'disabled') f.user.active = false;
    if (change === 'missing-user')
      f.manager.findOne.mockResolvedValue(null);
    const send = vi.fn();
    await expect(
      f.store.publish(
        f.revisions,
        change === 'anonymous' ? undefined : f.user,
        send,
      ),
    ).rejects.toMatchObject({ code: 'ANSWER_SOURCE_CHANGED' });
    expect(send).not.toHaveBeenCalled();
  });

  it('uses sorted shared row locks for the short publication transaction and releases on send failure', async () => {
    const f = fixture();
    const error = new Error('send failed');
    await expect(
      f.store.publish(f.revisions, f.user, () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(f.source.transaction).toHaveBeenCalledTimes(1);
    expect(f.manager.findOne).toHaveBeenCalledWith(
      User,
      expect.objectContaining({ lock: { mode: 'pessimistic_read' } }),
    );
    expect(f.manager.find).toHaveBeenCalledWith(
      Document,
      expect.objectContaining({
        lock: { mode: 'pessimistic_read' },
        order: { id: 'ASC' },
      }),
    );
    expect(f.manager.query).toHaveBeenCalledWith(
      "SET LOCAL lock_timeout = '1000ms'",
    );
  });

  it('does not read the database for a no-context refusal', async () => {
    const f = fixture();
    const send = vi.fn();
    await f.store.validate([]);
    await f.store.publish([], undefined, send);
    expect(send).toHaveBeenCalledOnce();
    expect(f.source.transaction).not.toHaveBeenCalled();
    expect(f.manager.find).not.toHaveBeenCalled();
  });

  it('checks all route index generations again before publishing', async () => {
    const f = fixture();
    const revisions = [
      {
        ...f.revisions[0],
        indexes: [{ pipeline: 'kg' as const, generation: 'old-kg' }],
      },
    ];
    f.manager.query.mockImplementation(async (sql) =>
      sql.includes('JOIN kh_index_head') ? [{ total: 1 }] : [],
    );
    await f.store.validate(revisions, f.user);
    f.manager.query.mockResolvedValue([{ total: 0 }]);
    const send = vi.fn();
    await expect(
      f.store.publish(revisions, f.user, send),
    ).rejects.toMatchObject({ code: 'ANSWER_SOURCE_CHANGED' });
    expect(send).not.toHaveBeenCalled();
  });
});
