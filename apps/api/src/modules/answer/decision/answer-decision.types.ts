import { z } from 'zod';
const text = z.string().trim().min(1).max(240);
export const questionPlanSchema = z
  .object({
    query: z.string().trim().min(1).max(1000),
    clarification: z.string().trim().min(1).max(300).nullable(),
    requirements: z.array(text).min(1).max(6),
  })
  .strict()
  .refine((x) => new Set(x.requirements).size === x.requirements.length);
export type QuestionPlan = z.infer<typeof questionPlanSchema>;
export const evidenceAssessmentSchema = z
  .object({
    clarification: z.string().trim().min(1).max(300).nullable().optional(),
    items: z
      .array(
        z
          .object({
            requirement: z.number().int().min(1).max(6),
            status: z.enum(['supported', 'missing', 'conflict']),
            evidence: z
              .array(
                z
                  .object({
                    sourceId: z.string().regex(/^S[1-9]\d*$/),
                    quote: z.string().trim().min(1).max(2000),
                  })
                  .strict(),
              )
              .max(12),
          })
          .strict(),
      )
      .min(1)
      .max(6),
  })
  .strict();
export type EvidenceAssessment = z.infer<typeof evidenceAssessmentSchema>;
export const answerReviewSchema = z
  .object({
    supported: z.boolean(),
    missing: z.array(z.number().int().min(1).max(6)).max(6),
  })
  .strict();
export type AnswerReview = z.infer<typeof answerReviewSchema>;
export type WorkflowResultStatus =
  | 'answered'
  | 'partial'
  | 'clarification'
  | 'updating'
  | 'insufficient'
  | 'conflict';
export type StopReason =
  | 'complete'
  | 'needs_clarification'
  | 'source_conflict'
  | 'index_not_ready'
  | 'no_evidence'
  | 'no_progress'
  | 'retrieval_limit'
  | 'incomplete_answer'
  | 'unsupported_answer'
  | 'invalid_evidence';
export const missingRequirements = (
  plan: QuestionPlan,
  assessment: EvidenceAssessment,
) =>
  assessment.items
    .filter((x) => x.status === 'missing')
    .map((x) => plan.requirements[x.requirement - 1]);
