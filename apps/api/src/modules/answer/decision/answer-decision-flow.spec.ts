import { describe, expect, it, vi } from 'vitest';
import { AnswerDecisionFlowService } from './answer-decision-flow.service';
import { AnswerDecisionService } from './answer-decision.service';
import { AnswerContextService } from '../answer-context.service';
import { AnswerParentContextService } from '../answer-parent-context.service';
import { AnswerGenerationService } from '../answer-generation.service';
import { AnswerPromptService } from '../answer-prompt.service';
import { AnswerQueryRefinementService } from '../answer-query-refinement.service';
import { AnswerCitationService } from '../answer-citation.service';
import { AnswerSourceAccessService } from '../answer-source-access.service';
import { runWithAnswerDeadline } from '../answer-execution';
import { source, answerOutput } from '../answer.fixture';
import { AnswerFailure } from '../answer-failure';
const plan = {
  query: '差旅材料和额度',
  clarification: null,
  requirements: ['申请材料', '额度'],
};
const evidence = (states: string[]) =>
  JSON.stringify({
    items: states.map((status, i) => ({
      requirement: i + 1,
      status,
      evidence:
        status === 'missing'
          ? []
          : [
              {
                sourceId: `S${i + 1}`,
                quote: i ? '额度五千元。' : '须交申请表。',
              },
            ],
    })),
  });
const review = (missing: number[] = [], supported = true) =>
  JSON.stringify({ supported, missing });
function fixture(
  outputs: unknown[],
  pools = [[source('a', '须交申请表。'), source('b', '额度五千元。')]],
) {
  const model = { generate: vi.fn() };
  outputs.forEach((x) =>
    x instanceof Error
      ? model.generate.mockRejectedValueOnce(x)
      : model.generate.mockResolvedValueOnce(
          typeof x === 'string' ? x : JSON.stringify(x),
        ),
  );
  const retrieval = { retrieve: vi.fn() };
  pools.forEach((x) =>
    retrieval.retrieve.mockResolvedValueOnce({
      items: x,
      graphUsed: false,
    }),
  );
  const prompts = new AnswerPromptService();
  const sources = {
    neighbors: vi.fn().mockResolvedValue([]),
    validate: vi.fn().mockResolvedValue(undefined),
  };
  const accessStore = {
    validate: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn(async (_r, _u, send) => send()),
  };
  const readiness = { pending: vi.fn().mockResolvedValue(false) };
  const flow = new AnswerDecisionFlowService(
    new AnswerDecisionService(model),
    readiness as any,
    retrieval as any,
    new AnswerParentContextService(
      new AnswerContextService(prompts),
      sources as any,
    ),
    new AnswerGenerationService(model, prompts),
    prompts,
    new AnswerQueryRefinementService(model),
    new AnswerCitationService(),
    new AnswerSourceAccessService(accessStore as any),
  );
  const publish = vi.fn();
  const run = (signal?: AbortSignal) =>
    runWithAnswerDeadline(
      (e) =>
        flow.run(
          { question: '差旅材料和额度', topK: 5 },
          { id: 'u', role: 'MEMBER', team: 'A' } as any,
          e,
          publish,
        ),
      signal,
    );
  return {
    model,
    retrieval,
    sources,
    accessStore,
    readiness,
    run,
    publish,
  };
}
const full = JSON.stringify({
  status: 'answered',
  claims: [
    {
      text: '须交申请表。',
      evidence: [{ sourceId: 'S1', quote: '须交申请表。' }],
    },
    {
      text: '额度五千元。',
      evidence: [{ sourceId: 'S2', quote: '额度五千元。' }],
    },
  ],
});
describe('controlled decision RAG', () => {
  it('analyzes, assesses, answers, reviews and publishes supported complete facts', async () => {
    const f = fixture([
      plan,
      evidence(['supported', 'supported']),
      full,
      review(),
    ]);
    expect(await f.run()).toMatchObject({
      status: 'answered',
      decision: {
        requirements: plan.requirements,
        missing: [],
        stopReason: 'complete',
        retrievalRounds: 1,
      },
    });
    expect(f.model.generate).toHaveBeenCalledTimes(4);
    expect(f.publish).toHaveBeenCalledOnce();
  });
  it('asks for missing subject without retrieving and treats the next submission as a new authorized request', async () => {
    const f = fixture([
      {
        query: '这个能报多少',
        clarification: '请说明是哪类报销？',
        requirements: ['报销上限'],
      },
    ]);
    expect(await f.run()).toMatchObject({
      status: 'clarification',
      answer: '请说明是哪类报销？',
      citations: [],
      contexts: [],
    });
    expect(f.retrieval.retrieve).not.toHaveBeenCalled();
    expect(f.model.generate).toHaveBeenCalledOnce();
  });
  it('fills an omitted answer from existing evidence without re-retrieving', async () => {
    const f = fixture([
      plan,
      evidence(['supported', 'supported']),
      answerOutput('须交申请表。', '须交申请表。'),
      review([2]),
      full,
      review(),
    ]);
    expect((await f.run()).status).toBe('answered');
    expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
    expect(f.model.generate).toHaveBeenCalledTimes(6);
  });
  it('returns supported partial output with explicit missing items after one unsuccessful completion', async () => {
    const f = fixture([
      plan,
      evidence(['supported', 'supported']),
      answerOutput('须交申请表。', '须交申请表。'),
      review([2]),
      answerOutput('须交申请表。', '须交申请表。'),
      review([2]),
    ]);
    expect(await f.run()).toMatchObject({
      status: 'partial',
      decision: { missing: ['额度'], stopReason: 'incomplete_answer' },
    });
    expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
  });
  it('publishes supported facts when the only refinement yields no query', async () => {
    const f = fixture([
      plan,
      evidence(['supported', 'missing']),
      { query: null },
      answerOutput('须交申请表。', '须交申请表。'),
      review([2]),
    ]);
    expect(await f.run()).toMatchObject({
      status: 'partial',
      decision: { missing: ['额度'], retrievalRounds: 1 },
      citations: [{ quotes: ['须交申请表。'] }],
    });
    expect(f.model.generate).toHaveBeenCalledTimes(5);
    expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
  });
  it('refines only the missing requirement before generating and retains original source identities', async () => {
    const f = fixture(
      [
        plan,
        evidence(['supported', 'missing']),
        { query: '差旅额度规程' },
        evidence(['supported', 'supported']),
        full,
        review(),
      ],
      [[source('a', '须交申请表。')], [source('b', '额度五千元。')]],
    );
    const result = await f.run();
    expect(result.status).toBe('answered');
    expect(result.contexts.map((x) => x.documentId)).toEqual([
      'doc-a',
      'doc-b',
    ]);
    expect(f.retrieval.retrieve).toHaveBeenCalledTimes(2);
    expect(f.model.generate.mock.calls[2][0]).toContain('额度');
  });
  it('stops duplicate normalized queries before a second retrieval', async () => {
    const f = fixture(
      [
        plan,
        evidence(['missing', 'missing']),
        { query: '差旅材料和额度？' },
      ],
      [[source('a', '须交申请表。')]],
    );
    expect(await f.run()).toMatchObject({
      status: 'insufficient',
      decision: { stopReason: 'no_progress' },
    });
    expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
  });
  it('stops if second retrieval only changes scores without adding evidence', async () => {
    const item = source('a', '须交申请表。');
    const f = fixture(
      [plan, evidence(['missing', 'missing']), { query: '额度规程' }],
      [[item], [{ ...item, score: 1, rerankScore: 1 }]],
    );
    expect(await f.run()).toMatchObject({
      status: 'insufficient',
      decision: { stopReason: 'no_progress' },
    });
    expect(f.model.generate).toHaveBeenCalledTimes(3);
  });
  it('does not mistake a global index backlog for the reason no evidence was found', async () => {
    const f = fixture([plan], [[]]);
    expect((await f.run()).status).toBe('insufficient');
    expect(f.readiness.pending).toHaveBeenCalledOnce();
  });
  it('returns updating only when a relevant authorized source is explicitly confirmed not ready', async () => {
    const f = fixture([plan], [[]]);
    f.readiness.pending.mockResolvedValue(true);
    expect(await f.run()).toMatchObject({
      status: 'updating',
      decision: { stopReason: 'index_not_ready' },
    });
  });
  it('publishes conflicting quotes separately instead of selecting a rule', async () => {
    const conflict = JSON.stringify({
      items: [
        {
          requirement: 1,
          status: 'conflict',
          evidence: [
            { sourceId: 'S1', quote: '须交申请表。' },
            { sourceId: 'S2', quote: '额度五千元。' },
          ],
        },
        { requirement: 2, status: 'missing', evidence: [] },
      ],
    });
    const f = fixture([plan, conflict]);
    expect(await f.run()).toMatchObject({
      status: 'conflict',
      conflicts: [{ sourceId: 'S1' }, { sourceId: 'S2' }],
      citations: [],
    });
    expect(f.model.generate).toHaveBeenCalledTimes(2);
  });
  it('unsupported conclusions get at most one correction then are withheld', async () => {
    const f = fixture([
      plan,
      evidence(['supported', 'supported']),
      full,
      review([], false),
      full,
      review([], false),
    ]);
    expect(await f.run()).toMatchObject({
      status: 'insufficient',
      decision: { stopReason: 'unsupported_answer' },
      contexts: [],
      citations: [],
    });
    expect(f.model.generate).toHaveBeenCalledTimes(6);
  });
  it('propagates failed model decisions without converting to knowledge insufficiency', async () => {
    const f = fixture([
      new AnswerFailure('MODEL_PAYMENT_REQUIRED', 'private'),
    ]);
    await expect(f.run()).rejects.toMatchObject({
      code: 'MODEL_PAYMENT_REQUIRED',
    });
    expect(f.publish).not.toHaveBeenCalled();
  });
  it('does not send sources to assessment when authorization fails', async () => {
    const f = fixture([plan]);
    f.accessStore.validate.mockRejectedValue(
      new AnswerFailure('ANSWER_SOURCE_CHANGED', 'revoked'),
    );
    await expect(f.run()).rejects.toMatchObject({
      code: 'ANSWER_SOURCE_CHANGED',
    });
    expect(f.model.generate).toHaveBeenCalledOnce();
  });
  it('cancels planning on disconnect and never publishes late work', async () => {
    const f = fixture([]);
    const controller = new AbortController();
    let release!: (x: string) => void;
    let start!: () => void;
    const started = new Promise<void>((r) => (start = r));
    f.model.generate.mockImplementation(
      () =>
        new Promise<string>((r) => {
          release = r;
          start();
        }),
    );
    const pending = expect(f.run(controller.signal)).rejects.toMatchObject(
      { code: 'ANSWER_CANCELLED' },
    );
    await started;
    controller.abort();
    await pending;
    release(JSON.stringify(plan));
    await new Promise((r) => setTimeout(r, 5));
    expect(f.publish).not.toHaveBeenCalled();
    expect(f.retrieval.retrieve).not.toHaveBeenCalled();
  });
});

it('returns partial supported facts after no-progress supplementary retrieval', async () => {
  const item = source('a', '须交申请表。');
  const f = fixture(
    [
      plan,
      evidence(['supported', 'missing']),
      { query: '额度规程' },
      answerOutput('须交申请表。', '须交申请表。'),
      review([2]),
    ],
    [[item], [item]],
  );
  expect(await f.run()).toMatchObject({
    status: 'partial',
    decision: { missing: ['额度'] },
  });
  expect(f.model.generate.mock.calls[3][0]).toContain(
    '只生成有证据的部分回答',
  );
  expect(f.retrieval.retrieve).toHaveBeenCalledTimes(2);
});
