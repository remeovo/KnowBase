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
  const run = (signal?: AbortSignal, question = plan.query) =>
    runWithAnswerDeadline(
      (e) =>
        flow.run(
          { question, topK: 5 },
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
  it('publishes an exact indexed quote when the model omits a W-4 currency escape', async () => {
    const displayed =
      'If more than one job has annual wages of more than $120,000 or there are more than three jobs, see Pub. 505 for additional tables';
    const indexed = displayed.replace('$120,000', String.raw`\$120,000`);
    const w4Plan = {
      ...plan,
      requirements: ['双周发薪次数', '补充表格的出版物'],
    };
    const count = {
      sourceId: 'S1',
      quote: 'if it pays every other week, enter 26',
    };
    const publication = { sourceId: 'S2', quote: displayed };
    const f = fixture(
      [
        w4Plan,
        {
          items: [count, publication].map((evidence, index) => ({
            requirement: index + 1,
            status: 'supported',
            evidence: [evidence],
          })),
        },
        {
          status: 'answered',
          claims: [
            { text: 'Enter 26.', evidence: [count] },
            { text: 'See Pub. 505.', evidence: [publication] },
          ],
        },
        review(),
      ],
      [[source('a', count.quote), source('b', '**Note:** ' + indexed + '.')]],
    );
    expect(await f.run()).toMatchObject({
      status: 'answered',
      citations: [{ quotes: [count.quote] }, { quotes: [indexed] }],
    });
    expect(f.publish).toHaveBeenCalledOnce();
    const reviewData = JSON.parse(
      f.model.generate.mock.calls[3][0].split('\n').at(-1),
    );
    expect(reviewData.assessment.items[1].evidence[0].quote).toBe(indexed);
    expect(reviewData.claims[1].evidence[0].quote).toBe(indexed);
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
  it.each([
    ['证书的有效期是多久？', '证书有效期', '证书会在三个工作日内寄达。'],
    [
      '企业版的并发任务上限是多少？',
      '企业版并发上限',
      '基础版最多同时运行 3 个任务。',
    ],
    [
      '1 月 3 日的申请费是多少？',
      '1 月 3 日的申请费',
      '1 月 2 日前的申请费为 50 元。',
    ],
  ])(
    'withholds sourced background after a correction still does not answer %s',
    async (question, requirement, quote) => {
      const assessment = {
        items: [
          {
            requirement: 1,
            status: 'supported',
            evidence: [{ sourceId: 'S1', quote }],
          },
        ],
      };
      const background = answerOutput(quote, quote);
      const f = fixture(
        [
          { query: question, clarification: null, requirements: [requirement] },
          assessment,
          background,
          review([1]),
          background,
          review([1]),
        ],
        [[source('a', quote)]],
      );
      const result = await f.run(undefined, question);
      expect(result).toMatchObject({
        status: 'insufficient',
        answer: '知识库中没有找到足够信息',
        citations: [],
        contexts: [],
        decision: { missing: [requirement], stopReason: 'incomplete_answer' },
      });
      expect(f.publish).toHaveBeenCalledExactlyOnceWith(result);
      expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
      expect(f.model.generate).toHaveBeenCalledTimes(6);
    },
  );
  it('recovers a complete answer without carrying over background from a draft that answered nothing', async () => {
    const background = '可在门户提交申请。';
    const f = fixture(
      [
        plan,
        evidence(['supported', 'supported']),
        answerOutput(background, background, 'S3'),
        review([1, 2]),
        full,
        review(),
      ],
      [
        [
          source('a', '须交申请表。'),
          source('b', '额度五千元。'),
          source('c', background),
        ],
      ],
    );
    expect(await f.run()).toMatchObject({
      status: 'answered',
      answer: '须交申请表。 [S1]\n额度五千元。 [S2]',
      citations: [{ sourceId: 'S1' }, { sourceId: 'S2' }],
      decision: { missing: [] },
    });
    expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
    expect(f.model.generate).toHaveBeenCalledTimes(6);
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
  it('merges a missing conclusion with the previously reviewed conclusion and references', async () => {
    const f = fixture([
      plan,
      evidence(['supported', 'supported']),
      answerOutput('须交申请表。', '须交申请表。'),
      review([2]),
      answerOutput('额度五千元。', '额度五千元。', 'S2'),
      review(),
    ]);
    expect(await f.run()).toMatchObject({
      status: 'answered',
      answer: '须交申请表。 [S1]\n额度五千元。 [S2]',
      citations: [{ sourceId: 'S1' }, { sourceId: 'S2' }],
    });
    expect(f.model.generate.mock.calls[4][0]).toContain(
      '"answerOnly":["额度"]',
    );
    expect(f.publish).toHaveBeenCalledOnce();
  });
  it('falls back to the reviewed partial answer when the supplement is unsupported', async () => {
    const f = fixture([
      plan,
      evidence(['supported', 'supported']),
      answerOutput('须交申请表。', '须交申请表。'),
      review([2]),
      answerOutput('额度五万元。', '额度五千元。', 'S2'),
      review([], false),
    ]);
    expect(await f.run()).toMatchObject({
      status: 'partial',
      answer: '须交申请表。 [S1]',
      decision: { missing: ['额度'] },
      citations: [{ sourceId: 'S1' }],
    });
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
      [plan, evidence(['missing', 'missing']), { query: '差旅材料和额度？' }],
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
    const f = fixture([plan, { query: null }], [[]]);
    expect((await f.run()).status).toBe('insufficient');
    expect(f.readiness.pending).toHaveBeenCalledOnce();
  });
  it('rephrases an empty first retrieval once and answers with the subsequent evidence', async () => {
    const f = fixture(
      [
        plan,
        { query: '差旅报销凭证与限额' },
        evidence(['supported', 'supported']),
        full,
        review(),
      ],
      [[], [source('a', '须交申请表。'), source('b', '额度五千元。')]],
    );
    expect(await f.run()).toMatchObject({
      status: 'answered',
      decision: { retrievalRounds: 2 },
      citations: [{ sourceId: 'S1' }, { sourceId: 'S2' }],
    });
    expect(f.model.generate.mock.calls[1][0]).toContain('"evidence":[]');
    expect(f.retrieval.retrieve).toHaveBeenLastCalledWith(
      '差旅报销凭证与限额',
      5,
      expect.any(Object),
    );
  });
  it('tries the original question when the analyzed query alone returned no evidence', async () => {
    const f = fixture(
      [],
      [[], [source('a', '须交申请表。'), source('b', '额度五千元。')]],
    );
    const outputs = [
      JSON.stringify({ ...plan, query: '异地公务报账凭证及封顶金额' }),
      evidence(['supported', 'supported']),
      full,
      review(),
    ];
    f.model.generate.mockImplementation(async (prompt: string) =>
      prompt.startsWith('你是知识库检索查询改写器')
        ? JSON.stringify({ query: null })
        : outputs.shift(),
    );
    expect(await f.run()).toMatchObject({
      status: 'answered',
      decision: { retrievalRounds: 2 },
      citations: [{ sourceId: 'S1' }, { sourceId: 'S2' }],
    });
    expect(f.retrieval.retrieve.mock.calls.map(([query]) => query)).toEqual([
      '异地公务报账凭证及封顶金额',
      '差旅材料和额度',
    ]);
    expect(f.model.generate).toHaveBeenCalledTimes(4);
    expect(f.publish).toHaveBeenCalledOnce();
  });
  it('does not bypass source readiness to retry the original question', async () => {
    const f = fixture([{ ...plan, query: '报账凭证' }], [[]]);
    f.readiness.pending.mockResolvedValue(true);
    expect(await f.run()).toMatchObject({ status: 'updating' });
    expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
    expect(f.model.generate).toHaveBeenCalledOnce();
  });
  it('reports all missing requirements when the second retrieval is also empty', async () => {
    const f = fixture([plan, { query: '差旅报销凭证与限额' }], [[], []]);
    expect(await f.run()).toMatchObject({
      status: 'insufficient',
      decision: { missing: plan.requirements, retrievalRounds: 2 },
    });
    expect(f.model.generate).toHaveBeenCalledTimes(2);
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
  it('does not publish a conflict label solely on the answer generator’s report', async () => {
    const f = fixture([
      plan,
      evidence(['supported', 'supported']),
      { status: 'conflict', claims: [] },
      evidence(['supported', 'supported']),
    ]);
    const result = await f.run();
    expect(result.status).toBe('insufficient');
    expect(result.conflicts).toBeUndefined();
    expect(f.model.generate.mock.calls[3][0]).toContain('重新核对');
  });
  it.each(['assessment', 'generation'])(
    'retains independently supported answers and conflict references from %s',
    async (stage) => {
      const quoteA = '额度五千元。',
        quoteB = '额度三千元。';
      const original = {
        version: 1,
        generation: 'active',
        contentId: 'content-a',
        chunkIndex: 0,
      };
      const conflict = {
        items: [
          {
            requirement: 1,
            status: 'supported',
            evidence: [{ sourceId: 'S1', quote: '须交申请表。' }],
          },
          {
            requirement: 2,
            status: 'conflict',
            evidence: [
              { sourceId: 'S2', quote: quoteA },
              { sourceId: 'S3', quote: quoteB },
            ],
          },
        ],
      };
      const f = fixture(
        [
          plan,
          ...(stage === 'generation'
            ? [
                evidence(['supported', 'supported']),
                { status: 'conflict', claims: [] },
              ]
            : []),
          conflict,
          answerOutput('须交申请表。', '须交申请表。'),
          review([2]),
        ],
        [
          [
            source('a', '须交申请表。'),
            source('b', quoteA, { sourceReference: original }),
            source('c', quoteB, {
              sourceReference: { ...original, contentId: 'content-b' },
            }),
          ],
        ],
      );
      expect(await f.run()).toMatchObject({
        status: 'partial',
        answer: '须交申请表。 [S1]',
        decision: { missing: [] },
        citations: [{ sourceId: 'S1' }],
        conflicts: [
          { requirement: '额度', quote: quoteA, sourceReference: original },
          {
            requirement: '额度',
            quote: quoteB,
            sourceReference: { contentId: 'content-b' },
          },
        ],
      });
      expect(
        f.model.generate.mock.calls.some(([prompt]) =>
          prompt.includes('"answerOnly":["申请材料"]'),
        ),
      ).toBe(true);
      expect(f.model.generate.mock.calls.at(-1)?.[0]).toContain(
        '正文裁定冲突项',
      );
      expect(f.publish).toHaveBeenCalledOnce();
    },
  );
  it.each([
    {
      question: '领证需要什么材料，证书有效多久？',
      requirements: ['领证材料', '证书有效期'],
      quotes: [
        '领证须出示身份证。',
        '证书有效期为一年。',
        '证书有效期为两年。',
      ],
    },
    {
      question: '归档文件是什么格式，保留多久？',
      requirements: ['归档格式', '保留时间'],
      quotes: [
        '归档文件采用 CSV 格式。',
        '归档文件保留 30 天。',
        '归档文件保留 60 天。',
      ],
    },
  ])(
    'keeps the checked answer when supplementing $question reveals a separate conflict',
    async ({ question, requirements, quotes: [fact, first, second] }) => {
      const supported = {
        requirement: 1,
        status: 'supported',
        evidence: [{ sourceId: 'S1', quote: fact }],
      };
      const original = { sourceId: 'S2', quote: first };
      const competing = { sourceId: 'S3', quote: second };
      const conflict = {
        requirement: 2,
        status: 'conflict',
        evidence: [original, competing],
      };
      const f = fixture(
        [
          { ...plan, query: question, requirements },
          {
            items: [
              supported,
              { requirement: 2, status: 'supported', evidence: [original] },
            ],
          },
          answerOutput(fact, fact),
          review([2]),
          { status: 'conflict', claims: [] },
          { items: [supported, conflict] },
        ],
        [[source('a', fact), source('b', first), source('c', second)]],
      );
      const result = await f.run(undefined, question);
      expect(result).toMatchObject({
        status: 'partial',
        answer: `${fact} [S1]`,
        citations: [{ sourceId: 'S1', quotes: [fact] }],
        conflicts: [
          { ...original, requirement: requirements[1] },
          { ...competing, requirement: requirements[1] },
        ],
        decision: { missing: [], stopReason: 'incomplete_answer' },
      });
      expect(f.publish).toHaveBeenCalledExactlyOnceWith(result);
      expect(f.model.generate).toHaveBeenCalledTimes(6);
    },
  );
  it.each([
    {
      question: '申请应交什么材料，审核多久？',
      requirements: ['申请材料', '审核时间'],
      quotes: [
        '申请时须提交登记表。',
        '审核在 3 天内完成。',
        '审核在 5 天内完成。',
      ],
      completes: true,
    },
    {
      question: '日志由谁导出，保存多久？',
      requirements: ['导出人', '保存期限'],
      quotes: ['值班员负责导出日志。', '日志保存 30 天。', '日志保存 90 天。'],
      completes: true,
    },
    {
      question: '供应商找谁接洽，多久结算？',
      requirements: ['接洽人', '结算时间'],
      quotes: [
        '由采购专员接洽供应商。',
        '验收后 15 天内结算。',
        '验收后 30 天内结算。',
      ],
      completes: false,
    },
  ])(
    'gives generation one chance to answer around a known conflict: $question',
    async ({
      question,
      requirements,
      quotes: [fact, first, second],
      completes,
    }) => {
      const decline = { status: 'conflict', claims: [] };
      const conflictEvidence = [
        { sourceId: 'S2', quote: first },
        { sourceId: 'S3', quote: second },
      ];
      const assessment = {
        items: [
          {
            requirement: 1,
            status: 'supported',
            evidence: [{ sourceId: 'S1', quote: fact }],
          },
          { requirement: 2, status: 'conflict', evidence: conflictEvidence },
        ],
      };
      const f = fixture(
        [
          { query: question, clarification: null, requirements },
          assessment,
          decline,
          ...(completes ? [answerOutput(fact, fact), review([2])] : [decline]),
        ],
        [[source('a', fact), source('b', first), source('c', second)]],
      );
      const result = await f.run(undefined, question);
      expect(result).toMatchObject({
        status: completes ? 'partial' : 'conflict',
        conflicts: conflictEvidence.map((excerpt) => ({
          ...excerpt,
          requirement: requirements[1],
        })),
        citations: completes ? [{ sourceId: 'S1', quotes: [fact] }] : [],
        decision: {
          missing: completes ? [] : [requirements[0]],
          retrievalRounds: 1,
          stopReason: completes ? 'incomplete_answer' : 'source_conflict',
        },
        ...(completes ? {} : { contexts: [] }),
      });
      if (completes) expect(result.answer).toBe(`${fact} [S1]`);
      expect(f.model.generate.mock.calls[3][0]).toContain(
        `"answerOnly":${JSON.stringify([requirements[0]])}`,
      );
      expect(f.model.generate).toHaveBeenCalledTimes(completes ? 5 : 4);
      expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
      expect(f.publish).toHaveBeenCalledExactlyOnceWith(result);
    },
  );
  it('withholds a checked answer if the later conflict affects that same requirement', async () => {
    const original = { sourceId: 'S1', quote: '须交申请表。' };
    const competing = { sourceId: 'S3', quote: '无需申请表。' };
    const f = fixture(
      [
        plan,
        evidence(['supported', 'supported']),
        answerOutput(original.quote, original.quote),
        review([2]),
        { status: 'conflict', claims: [] },
        {
          items: [
            {
              requirement: 1,
              status: 'conflict',
              evidence: [original, competing],
            },
            { requirement: 2, status: 'missing', evidence: [] },
          ],
        },
      ],
      [
        [
          source('a', original.quote),
          source('b', '额度五千元。'),
          source('c', competing.quote),
        ],
      ],
    );
    const result = await f.run();
    expect(result).toMatchObject({
      status: 'conflict',
      citations: [],
      contexts: [],
      conflicts: [original, competing],
      decision: { missing: ['额度'], stopReason: 'source_conflict' },
    });
    expect(f.publish).toHaveBeenCalledExactlyOnceWith(result);
    expect(f.model.generate).toHaveBeenCalledTimes(6);
  });
  it('publishes verified conflict without upgrading background to a partial answer', async () => {
    const background = '可在门户提交申请。';
    const items = [
      {
        requirement: 1,
        status: 'supported',
        evidence: [{ sourceId: 'S1', quote: background }],
      },
      {
        requirement: 2,
        status: 'conflict',
        evidence: [
          { sourceId: 'S2', quote: '额度五千元。' },
          { sourceId: 'S3', quote: '额度三千元。' },
        ],
      },
    ];
    const draft = answerOutput(background, background);
    const f = fixture(
      [plan, { items }, draft, review([1, 2]), draft, review([1, 2])],
      [
        [
          source('a', background),
          source('b', '额度五千元。'),
          source('c', '额度三千元。'),
        ],
      ],
    );
    expect(await f.run()).toMatchObject({
      status: 'conflict',
      citations: [],
      contexts: [],
      decision: { missing: ['申请材料'] },
      conflicts: items[1].evidence.map(({ quote }) => ({ quote })),
    });
    expect(f.publish).toHaveBeenCalledOnce();
  });
  it('reports conflict without choosing a side when generation fails review twice', async () => {
    const item = {
      requirement: 2,
      status: 'conflict',
      evidence: [
        { sourceId: 'S2', quote: '额度五千元。' },
        { sourceId: 'S3', quote: '额度三千元。' },
      ],
    };
    const assessment = {
      items: [
        {
          requirement: 1,
          status: 'supported',
          evidence: [{ sourceId: 'S1', quote: '须交申请表。' }],
        },
        item,
      ],
    };
    const f = fixture(
      [plan, assessment, full, review([], false), full, review([], false)],
      [
        [
          source('a', '须交申请表。'),
          source('b', '额度五千元。'),
          source('c', '额度三千元。'),
        ],
      ],
    );
    expect(await f.run()).toMatchObject({
      status: 'conflict',
      citations: [],
      contexts: [],
      conflicts: item.evidence.map(({ quote }) => ({ quote })),
    });
    expect(f.model.generate).toHaveBeenCalledTimes(6);
    expect(f.retrieval.retrieve).toHaveBeenCalledOnce();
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
      decision: {
        missing: plan.requirements,
        stopReason: 'unsupported_answer',
      },
      contexts: [],
      citations: [],
    });
    expect(f.model.generate).toHaveBeenCalledTimes(6);
  });
  it('propagates failed model decisions without converting to knowledge insufficiency', async () => {
    const f = fixture([new AnswerFailure('MODEL_PAYMENT_REQUIRED', 'private')]);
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
    const pending = expect(f.run(controller.signal)).rejects.toMatchObject({
      code: 'ANSWER_CANCELLED',
    });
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
  expect(f.model.generate.mock.calls[3][0]).toContain('只生成有证据的部分回答');
  expect(f.retrieval.retrieve).toHaveBeenCalledTimes(2);
});
