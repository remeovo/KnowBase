import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../auth/auth.types';
import { SourceQueryService } from '../rag/source-query.service';
import { User } from '../users/entities/user.entity';
import { lockOrganizationAdmin } from '../users/organization/organization-admin-write';
import { WorkspaceAccessStore } from '../workspaces/workspace-access.store';
import { withWorkspace } from '../workspaces/workspace-context';
import type {
  ApprovedTravelPolicyDto,
  TravelPolicyQueryDto,
} from './travel-policy.dto';
import {
  isPolicyDate,
  normalizePolicyScope,
  resolveTravelPolicy,
  type TravelPolicyResult,
} from './travel-policy-rules';
import { toTravelEvidence, TravelPolicySources } from './travel-policy-sources';
import { TravelPolicyStore } from './travel-policy.store';

@Injectable()
export class TravelPolicyService {
  constructor(
    private readonly db: DataSource,
    private readonly workspaces: WorkspaceAccessStore,
    private readonly store: TravelPolicyStore,
    private readonly sources: TravelPolicySources,
    private readonly sourceQuery: SourceQueryService,
  ) {}

  async lookup(
    input: TravelPolicyQueryDto,
    user: AuthUser,
    send: (result: TravelPolicyResult) => void,
  ) {
    const { date, approval } = input;
    const city = normalizePolicyScope(input.city ?? '');
    const traveler = normalizePolicyScope(input.traveler ?? '');
    if (date && !isPolicyDate(date))
      throw new BadRequestException('请输入有效的出差日期');
    const missing = (['date', 'city', 'traveler'] as const).filter(
      (key) => !{ date, city, traveler }[key],
    );
    const workspace = user.workspace;
    if (workspace?.kind !== 'ORGANIZATION')
      throw new ForbiddenException('请先选择组织工作区');
    await this.db.transaction(async (manager) => {
      await manager.query("SET LOCAL lock_timeout = '1000ms'");
      await manager.query("SET LOCAL statement_timeout = '1500ms'");
      await manager.query('SELECT id FROM kh_workspace WHERE id=$1 FOR SHARE', [
        workspace.id,
      ]);
      const fresh = await manager.findOne(User, {
        where: { id: user.id },
        lock: { mode: 'pessimistic_read' },
      });
      const member = await this.workspaces.find(
        user.id,
        workspace.id,
        manager,
        true,
      );
      if (!fresh?.active || member?.kind !== 'ORGANIZATION')
        throw new ForbiddenException('当前组织工作区不可访问');
      if (missing.length) {
        send({ status: 'clarification', fields: missing });
        return;
      }
      const candidates = await this.store.candidates(
        manager,
        workspace.id,
        city,
        traveler,
        date!,
      );
      const current = await this.sources.current(
        manager,
        candidates,
        withWorkspace(fresh, member),
      );
      send(
        resolveTravelPolicy(
          current.map(({ row, title }) => ({
            ...toTravelEvidence(row, title),
            amountFen: row.amountFen,
            approvedAmountFen: row.approvedAmountFen,
          })),
          approval ?? undefined,
        ),
      );
    });
  }

  async approve(input: ApprovedTravelPolicyDto, actor: AuthUser, id?: string) {
    if (actor.workspace?.kind !== 'ORGANIZATION')
      throw new ForbiddenException('请先选择组织工作区');
    const city = normalizePolicyScope(input.city);
    const traveler = normalizePolicyScope(input.traveler);
    if (!city || city.length > 80 || !traveler || traveler.length > 80)
      throw new BadRequestException('请填写适用城市和人员类别');
    if (
      !isPolicyDate(input.startsOn) ||
      (input.endsBefore != null &&
        (!isPolicyDate(input.endsBefore) || input.endsBefore <= input.startsOn))
    ) {
      throw new BadRequestException('请填写有效的生效日期和失效日期');
    }
    if (
      input.approvedAmountFen != null &&
      input.approvedAmountFen < input.amountFen
    )
      throw new BadRequestException('预审批上限须大于或等于常规上限');
    if (id && !input.revision)
      throw new BadRequestException('请提供当前审核版本');
    const source = await this.sourceQuery.resolve(
      input.documentId,
      input,
      actor,
    );
    if (!source.excerpt?.includes(input.quote))
      throw new BadRequestException('引用必须逐字存在于所选原文片段');
    return this.db.transaction(async (manager) => {
      const workspace = await lockOrganizationAdmin(manager, actor);
      if (!(await this.sources.current(manager, [input], actor)).length)
        throw new ConflictException('原文已换版，请重新选择片段');
      return this.store.save(
        manager,
        workspace,
        actor,
        { ...input, city, traveler },
        id,
      );
    });
  }
}
