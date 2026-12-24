import { Injectable, Logger, Optional } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { HybridSearchItem } from '../search/hybrid-search.service';
import { ParentContextSourceService } from '../rag/parent-context/parent-context-source.service';
import { AnswerContextService } from './answer-context.service';
import { checkAnswerDeadline } from './answer-execution';
import { AnswerFailure } from './answer-failure';
import { observeAsyncStage } from '../observability/answer-telemetry';
import { AnswerDirectedContextService } from './answer-directed-context.service';

// Preserve primary evidence first. Parent text supplements it with its own source ID.
@Injectable()
export class AnswerParentContextService {
  private readonly logger = new Logger(AnswerParentContextService.name);
  constructor(
    private readonly context: AnswerContextService,
    private readonly sources: ParentContextSourceService,
    @Optional() private readonly directed?: AnswerDirectedContextService,
  ) {}

  async supplement(
    question: string,
    base: Awaited<ReturnType<AnswerParentContextService['build']>>,
    items: HybridSearchItem[],
    user?: AuthUser,
  ) {
    // Retained first-round identities must still be current when evidence is merged.
    for (const item of base.items) await this.sources.validate(item, user);
    const additional = await this.buildBase(question, items, user);
    const merged = {
      ...this.context.supplement(question, base, additional.items),
      expansion: additional.expansion,
    };
    return this.directed?.supplement(question, merged, user) ?? merged;
  }

  async build(
    question: string,
    items: HybridSearchItem[],
    user?: AuthUser,
  ) {
    const base = await this.buildBase(question, items, user);
    return this.directed?.supplement(question, base, user) ?? base;
  }

  private async buildBase(
    question: string,
    items: HybridSearchItem[],
    user?: AuthUser,
  ) {
    const base = this.context.build(question, items);
    const groups: HybridSearchItem[][] = [];
    let failed = 0;
    await observeAsyncStage('context.expand', async () => {
      for (const anchor of base.items) {
        if (
          anchor.contentRange ||
          !anchor.sourceReference ||
          anchor.sources.includes('graph')
        )
          continue;
        checkAnswerDeadline();
        try {
          groups.push(await this.sources.neighbors(anchor, user));
        } catch (error) {
          checkAnswerDeadline();
          if (error instanceof AnswerFailure) throw error;
          failed++;
          this.logger.warn(
            'Parent context read failed; preserving primary evidence',
          );
        }
      }
    });
    // Round robin prevents the first document from consuming every free context slot.
    const supplemental = Array.from(
      { length: Math.max(0, ...groups.map((g) => g.length)) },
      (_, i) => groups.flatMap((g) => (g[i] ? [g[i]] : [])),
    ).flat();
    const result = this.context.supplement(question, base, supplemental);
    return {
      ...result,
      expansion: {
        policy: 'fixed' as const,
        candidates: supplemental.length,
        added: result.items.length - base.items.length,
        failed,
      },
    };
  }
}
