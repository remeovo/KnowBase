import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../auth/auth.types';
import { lockOrganizationAdmin } from '../users/organization/organization-admin-write';
import type { ApprovedTravelPolicyDto } from './travel-policy.dto';

const policyColumns = `p.id, p.revision, p.city, p.traveler,
  to_char(p.starts_on,'YYYY-MM-DD') AS "startsOn", to_char(p.ends_before,'YYYY-MM-DD') AS "endsBefore",
  p.amount_fen AS "amountFen", p.approved_amount_fen AS "approvedAmountFen", p.quote, p.enabled,
  p.document_id AS "documentId", p.document_version AS version, p.content_id AS "contentId",
  p.generation, p.chunk_index AS "chunkIndex"`;

export type TravelPolicyRow = Omit<
  ApprovedTravelPolicyDto,
  'endsBefore' | 'approvedAmountFen' | 'revision'
> & {
  id: string;
  revision: number;
  endsBefore: string | null;
  approvedAmountFen: number | null;
  enabled: boolean;
};

@Injectable()
export class TravelPolicyStore {
  constructor(private readonly db: DataSource) {}

  async list(actor: AuthUser, after?: string) {
    return this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      const rows = await manager.query<
        (TravelPolicyRow & { title: string; current: boolean })[]
      >(
        `SELECT ${policyColumns}, d.title, (d.status = 'PUBLISHED' AND d.version = p.document_version
           AND d.content_id = p.content_id AND h.document_id IS NOT NULL) AS current
         FROM kh_travel_policy p JOIN kh_document d ON d.id = p.document_id AND d.workspace_id = p.workspace_id
         LEFT JOIN kh_index_head h ON h.document_id = p.document_id AND h.pipeline = 'rag'
           AND h.version = p.document_version AND h.generation = p.generation AND NOT h.deleted
         WHERE p.workspace_id = $1 AND ($2::uuid IS NULL OR p.id > $2)
         ORDER BY p.id LIMIT 51`,
        [workspace, after ?? null],
      );
      const items = rows
        .slice(0, 50)
        .map((row) => ({ ...row, quote: row.current ? row.quote : '' }));
      return { items, next: rows.length > 50 ? items.at(-1)!.id : null };
    });
  }

  candidates(
    manager: EntityManager,
    workspace: string,
    city: string,
    traveler: string,
    date: string,
  ) {
    return manager.query<TravelPolicyRow[]>(
      `SELECT ${policyColumns} FROM kh_travel_policy p
       WHERE p.workspace_id = $1 AND p.city = $2 AND p.traveler = $3 AND p.enabled
         AND p.starts_on <= $4::date AND (p.ends_before IS NULL OR $4::date < p.ends_before)
       ORDER BY p.id`,
      [workspace, city, traveler, date],
    );
  }

  async save(
    manager: EntityManager,
    workspace: string,
    actor: AuthUser,
    row: ApprovedTravelPolicyDto,
    id?: string,
  ) {
    const values = [
      workspace,
      row.documentId,
      row.version,
      row.contentId,
      row.generation,
      row.chunkIndex,
      row.quote,
      row.city,
      row.traveler,
      row.startsOn,
      row.endsBefore ?? null,
      row.amountFen,
      row.approvedAmountFen ?? null,
      actor.id,
    ];
    const sql = id
      ? `UPDATE kh_travel_policy SET document_id=$2, document_version=$3, content_id=$4, generation=$5,
           chunk_index=$6, quote=$7, city=$8, traveler=$9, starts_on=$10, ends_before=$11,
           amount_fen=$12, approved_amount_fen=$13, reviewed_by=$14, reviewed_at=clock_timestamp(), enabled=true,
           revision=revision+1 WHERE workspace_id=$1 AND id=$15 AND revision=$16 RETURNING id, revision`
      : `INSERT INTO kh_travel_policy (workspace_id,document_id,document_version,content_id,generation,
           chunk_index,quote,city,traveler,starts_on,ends_before,amount_fen,approved_amount_fen,reviewed_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, revision`;
    return this.write(
      manager,
      sql,
      id ? [...values, id, row.revision] : values,
      workspace,
      id,
    );
  }

  async withdraw(actor: AuthUser, id: string, revision: number) {
    return this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      return this.write(
        manager,
        `UPDATE kh_travel_policy SET enabled=false, revision=revision+1, reviewed_by=$4, reviewed_at=clock_timestamp()
         WHERE workspace_id=$1 AND id=$2 AND revision=$3 RETURNING id, revision`,
        [workspace, id, revision, actor.id],
        workspace,
        id,
      );
    });
  }

  private async write(
    manager: EntityManager,
    sql: string,
    params: unknown[],
    workspace: string,
    id?: string,
  ) {
    const [result] = await manager.query<{ id: string; revision: number }[]>(
      `WITH changed AS (${sql}) SELECT * FROM changed`,
      params,
    );
    if (result) return result;
    const [existing] = await manager.query(
      'SELECT 1 FROM kh_travel_policy WHERE workspace_id=$1 AND id=$2',
      [workspace, id],
    );
    if (!existing) throw new NotFoundException('差旅条款不存在');
    throw new ConflictException('差旅条款已变更，请刷新后重试');
  }
}
