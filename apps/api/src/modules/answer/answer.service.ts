import { runAnswerWorkflow } from './workflow/answer-workflow';
import {
  AnswerSourceAccessService,
  AnswerSourceLease,
} from './answer-source-access.service';
import { Injectable, Optional } from '@nestjs/common';
import { AnswerQueryRefinementService } from './answer-query-refinement.service';
import {
  withAnswerTelemetry,
  observeAsyncStage,
  observeSyncStage,
} from '../observability/answer-telemetry';
import {
  AnswerCitation,
  AnswerCitationService,
} from './answer-citation.service';
import { AnswerParentContextService } from './answer-parent-context.service';
import { AnswerGenerationService } from './answer-generation.service';
import { ANSWER_REFUSAL } from './answer-citation-validation';
import { AnswerQuestionDto } from './dto/answer-question.dto';
import {
  HybridSearchItem,
  HybridSearchSource,
} from '../search/hybrid-search.service';
import { ObservabilityService } from '../observability/observability.service';
import { AuthUser } from '../auth/auth.types';
import { AnswerRetrievalService } from './answer-retrieval.service';
import {
  AnswerExecution,
  checkAnswerDeadline,
  runWithAnswerDeadline,
} from './answer-execution';
import {
  WorkflowResultStatus,
  StopReason,
} from './decision/answer-decision.types';
import { AnswerDecisionFlowService } from './decision/answer-decision-flow.service';
import {
  AnswerContentRange,
  AnswerContextItem,
} from './answer-context.types';

export interface AnswerResult {
  question: string;
  status: WorkflowResultStatus;
  decision?: {
    requirements: string[];
    missing: string[];
    stopReason: StopReason;
    retrievalRounds: number;
  };
  conflicts?: Array<{
    requirement: string;
    sourceId: string;
    title: string;
    documentId: string;
    sourceReference?: HybridSearchItem['sourceReference'];
    quote: string;
  }>;
  answer: string;
  citations: AnswerCitation[];
  contexts: Array<{
    sourceId: string;
    documentId: string;
    chunkId?: string;
    title: string;
    content?: string;
    score: number;
    sourceType: HybridSearchSource;
    contentRange?: AnswerContentRange;
    contextOrigin?: HybridSearchItem['contextOrigin'];
  }>;
}

@Injectable()
export class AnswerService {
  constructor(
    private readonly retrieval: AnswerRetrievalService,
    private readonly context: AnswerParentContextService,
    private readonly generation: AnswerGenerationService,
    private readonly citations: AnswerCitationService,
    private readonly observability: ObservabilityService,
    private readonly sourceAccess: AnswerSourceAccessService,
    @Optional() private readonly refinement?: AnswerQueryRefinementService,
    @Optional() private readonly decisionFlow?: AnswerDecisionFlowService,
  ) {}

  async answer(
    query: AnswerQuestionDto,
    user?: AuthUser,
    requestId?: string,
    signal?: AbortSignal,
    publish?: (result: AnswerResult) => void,
  ): Promise<AnswerResult> {
    const question = query.question.trim();
    const trace = this.observability.startAnswerTrace(
      question,
      query.topK,
      requestId,
    );
    let execution: AnswerExecution | undefined;
    let sourceLease: AnswerSourceLease | undefined;
    return withAnswerTelemetry(trace.telemetry, async () => {
      try {
        return await runWithAnswerDeadline(async (activeExecution) => {
          execution = activeExecution;
          if (this.decisionFlow) {
            const result = await this.decisionFlow.run(
              query,
              user,
              activeExecution,
              publish,
            );
            this.observability.completeAnswer(
              trace,
              {
                answer: result.answer,
                citations: result.citations,
                contextCount: result.contexts.length,
              },
              {
                status:
                  result.status === 'answered' ||
                  result.status === 'partial'
                    ? 'success'
                    : 'refusal',
                outcome: result.status,
                modelCalls: activeExecution.modelCalls,
                transportRetries: activeExecution.transportRetries,
              },
            );
            return result;
          }
          let items: HybridSearchItem[] = [];
          let context!: Awaited<
            ReturnType<AnswerParentContextService['build']>
          >;
          let groundedItems: AnswerContextItem[] = [];
          let generated!: Awaited<
            ReturnType<AnswerGenerationService['generate']>
          >;
          let result!: AnswerResult;
          let answerable = false;
          let retrievalQuery = question;
          let rounds = 0;
          let evidenceChanged = true;
          await runAnswerWorkflow(
            {
              retrieve: async () => {
                activeExecution.stage = 'retrieval';
                rounds++;
                const retrievalStartedAt = Date.now();
                const retrieval = await observeAsyncStage(
                  'retrieval.total',
                  () =>
                    this.retrieval.retrieve(
                      retrievalQuery,
                      query.topK,
                      user,
                    ),
                );
                checkAnswerDeadline();
                items = retrieval.items.filter((item) =>
                  item.content?.trim(),
                );
                this.observability.recordRetrieval(
                  trace,
                  { query: retrievalQuery, topK: query.topK },
                  {
                    itemCount: items.length,
                    items: this.toTraceItems(items),
                    graphUsed: retrieval.graphUsed,
                  },
                  Date.now() - retrievalStartedAt,
                );
              },
              context: async () => {
                activeExecution.stage = 'context';
                const groundingStartedAt = Date.now();
                const previous = groundedItems;
                context = await observeAsyncStage('context.build', () =>
                  rounds === 1
                    ? this.context.build(question, items, user)
                    : this.context.supplement(
                        question,
                        context,
                        items,
                        user,
                      ),
                );
                evidenceChanged =
                  JSON.stringify(previous) !==
                  JSON.stringify(context.items);
                groundedItems = context.items;
                this.observability.recordGrounding(
                  trace,
                  { question, candidateCount: items.length },
                  {
                    selectedCount: groundedItems.length,
                    promptBytes: context.promptBytes,
                    selectionPolicy: context.selectionPolicy,
                    omittedCount: context.omittedCount,
                    expansion: context.expansion,
                    selectedChunkIds: groundedItems.map(
                      (item) => item.chunkId ?? item.documentId,
                    ),
                  },
                  Date.now() - groundingStartedAt,
                );
              },
              authorize: async () => {
                checkAnswerDeadline();
                // Keep the first lease watching throughout re-query and handover.
                const nextLease = await this.sourceAccess.watch(
                  groundedItems,
                  user,
                  activeExecution,
                );
                sourceLease?.close();
                sourceLease = nextLease;
                checkAnswerDeadline();
              },
              generate: async () => {
                activeExecution.stage = 'generation';
                if (rounds > 1 && !evidenceChanged) return;
                generated = groundedItems.length
                  ? await observeAsyncStage('generation.total', () =>
                      this.generation.generate(
                        context.prompt,
                        groundedItems,
                      ),
                    )
                  : {
                      modelName: 'none',
                      status: 'insufficient' as const,
                      answer: ANSWER_REFUSAL,
                      sourceIds: [],
                      claims: [],
                      attempts: [],
                      outcome: 'no-context',
                    };
                checkAnswerDeadline();
                for (const attempt of generated.attempts) {
                  this.observability.recordGeneration(
                    trace,
                    {
                      prompt: attempt.prompt,
                      model: generated.modelName,
                    },
                    attempt.output,
                    attempt.latencyMs,
                  );
                }
              },
              cite: async () => {
                activeExecution.stage = 'citation';
                const answer = generated.answer;
                answerable = generated.status === 'answered';
                result = {
                  question,
                  status: generated.status,
                  answer: answer,
                  citations: answerable
                    ? observeSyncStage('citation.build', () =>
                        this.citations.build(
                          answer,
                          groundedItems,
                          generated.claims,
                        ),
                      )
                    : [],
                  contexts: answerable
                    ? this.toContexts(groundedItems)
                    : [],
                };
                checkAnswerDeadline();
              },
              publish: async () => {
                await sourceLease!.publish(() => {
                  if (publish) publish(result);
                });
              },
            },
            activeExecution.signal,
            this.refinement
              ? {
                  eligible: () =>
                    groundedItems.length > 0 &&
                    generated.status === 'insufficient' &&
                    generated.outcome === 'refusal',
                  refine: async () => {
                    const refined = await this.refinement!.refine(
                      question,
                      groundedItems,
                    );
                    if (!refined) return false;
                    retrievalQuery = refined;
                    return true;
                  },
                }
              : undefined,
          );
          this.observability.completeAnswer(
            trace,
            {
              answer: result.answer,
              citations: result.citations,
              contextCount: result.contexts.length,
            },
            {
              status: answerable ? 'success' : 'refusal',
              outcome: generated.outcome,
              generationAttempts: generated.attempts.length,
              modelCalls: activeExecution.modelCalls,
              transportRetries: activeExecution.transportRetries,
              recoveredFailureCode: activeExecution.lastFailureCode,
            },
          );
          return result;
        }, signal);
      } catch (error) {
        this.observability.failAnswer(trace, error, {
          stage: execution?.stage,
          modelCalls: execution?.modelCalls ?? 0,
          transportRetries: execution?.transportRetries ?? 0,
        });
        throw error;
      } finally {
        sourceLease?.close();
      }
    });
  }

  private toContexts(items: AnswerContextItem[]) {
    return items.map((item, index) => ({
      sourceId: `S${index + 1}`,
      documentId: item.documentId,
      chunkId: item.chunkId,
      title: item.title,
      content: item.content,
      ...(item.contentRange ? { contentRange: item.contentRange } : {}),
      ...(item.contextOrigin ? { contextOrigin: item.contextOrigin } : {}),
      score: item.rerankScore,
      sourceType: item.sources.includes('graph')
        ? 'graph'
        : (item.sources[0] ?? 'semantic'),
    }));
  }

  private toTraceItems(items: HybridSearchItem[]) {
    return items.map((item) => ({
      documentId: item.documentId,
      chunkId: item.chunkId,
      title: item.title,
      score: item.rerankScore,
    }));
  }
}
