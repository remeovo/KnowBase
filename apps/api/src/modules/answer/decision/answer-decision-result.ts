import type { AnswerResult } from '../answer.service';
import type { AnswerGenerationService } from '../answer-generation.service';
import type { AnswerParentContextService } from '../answer-parent-context.service';
import { AnswerCitationService } from '../answer-citation.service';
import {
  QuestionPlan,
  EvidenceAssessment,
  WorkflowResultStatus,
  StopReason,
} from './answer-decision.types';
interface DecisionResultInput {
  question: string;
  status: WorkflowResultStatus;
  message: string;
  reason: StopReason;
  round: number;
  plan: QuestionPlan;
  missing: string[];
  context?: Awaited<ReturnType<AnswerParentContextService['build']>>;
  generated?: Awaited<ReturnType<AnswerGenerationService['generate']>>;
  assessment?: EvidenceAssessment;
}
// Present only checked claims as answers; conflicting quotes are a separate payload.
export function buildDecisionResult(
  input: DecisionResultInput,
  citations: AnswerCitationService,
): AnswerResult {
  const {
    question,
    status,
    message,
    reason,
    round,
    plan,
    missing,
    context,
    generated,
    assessment,
  } = input;
  const answerable = status === 'answered' || status === 'partial';
  if (answerable && (!generated || generated.status !== 'answered' || !context))
    throw Error('Answerable workflow requires validated claims');
  const result: AnswerResult = {
    question,
    status,
    answer: answerable ? generated!.answer : message,
    citations: answerable
      ? citations.build(generated!.answer, context!.items, generated!.claims)
      : [],
    contexts: answerable
      ? context!.items.map((x, i) => ({
          sourceId: `S${i + 1}`,
          documentId: x.documentId,
          chunkId: x.chunkId,
          title: x.title,
          content: x.content,
          score: x.rerankScore,
          sourceType: x.sources.includes('graph')
            ? 'graph'
            : (x.sources[0] ?? 'semantic'),
          ...(x.contentRange ? { contentRange: x.contentRange } : {}),
          ...(x.contextOrigin ? { contextOrigin: x.contextOrigin } : {}),
        }))
      : [],
    decision: {
      requirements: plan.requirements,
      missing: status === 'insufficient' ? plan.requirements : missing,
      stopReason: reason,
      retrievalRounds: round,
    },
  };
  if (status === 'conflict' || status === 'partial') {
    const conflicts =
      assessment?.items
        .filter((x) => x.status === 'conflict')
        .flatMap((x) =>
          x.evidence.map((e) => {
            const item = context!.items[Number(e.sourceId.slice(1)) - 1];
            return {
              requirement: plan.requirements[x.requirement - 1],
              sourceId: e.sourceId,
              title: item.title,
              documentId: item.documentId,
              sourceReference: item.sourceReference,
              quote: e.quote,
            };
          }),
        ) ?? [];
    if (conflicts.length || status === 'conflict') result.conflicts = conflicts;
  }
  return result;
}
