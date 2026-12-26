import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { integerOption } from '../ingestion/numeric-option';

const user = {
  key: 'user_id',
  table: 'kh_answer_request_budget',
  code: 'ANSWER_DAILY_LIMIT',
  message: 'Daily answer request quota reached',
} as const;
const workspace = {
  key: 'workspace_id',
  table: 'kh_workspace_answer_budget',
  code: 'WORKSPACE_ANSWER_DAILY_LIMIT',
  message: 'Workspace daily answer request quota reached',
} as const;

@Injectable()
export class AnswerRequestBudgetService {
  private readonly dailyLimit: number;
  private readonly workspaceLimit: number;

  constructor(
    private readonly database: DataSource,
    config: ConfigService,
  ) {
    this.dailyLimit = integerOption(
      config,
      'ANSWER_DAILY_REQUESTS_PER_USER',
      120,
    );
    this.workspaceLimit = integerOption(
      config,
      'ANSWER_DAILY_REQUESTS_PER_WORKSPACE',
      0,
      0,
    );
  }

  async reserve(userId: string, workspaceId: string): Promise<void> {
    if (!this.workspaceLimit)
      return this.increment(this.database, user, userId, this.dailyLimit);
    await this.database.transaction(async (manager) => {
      await this.increment(manager, user, userId, this.dailyLimit);
      await this.increment(
        manager,
        workspace,
        workspaceId,
        this.workspaceLimit,
      );
    });
  }

  private async increment(
    database: Pick<DataSource | EntityManager, 'query'>,
    limit: typeof user | typeof workspace,
    id: string,
    ceiling: number,
  ): Promise<void> {
    const rows: Array<{ requests: number }> = await database.query(
      `INSERT INTO ${limit.table} AS budget (${limit.key}, window_day, requests) ` +
        "VALUES ($1, (transaction_timestamp() AT TIME ZONE 'UTC')::date, 1) " +
        `ON CONFLICT (${limit.key}) DO UPDATE SET window_day = EXCLUDED.window_day, ` +
        'requests = CASE WHEN budget.window_day = EXCLUDED.window_day THEN budget.requests + 1 ELSE 1 END ' +
        'WHERE budget.window_day < EXCLUDED.window_day OR ' +
        '(budget.window_day = EXCLUDED.window_day AND budget.requests < $2) RETURNING requests',
      [id, ceiling],
    );
    if (!rows.length)
      throw new HttpException(
        {
          code: limit.code,
          message: limit.message,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
  }
}
