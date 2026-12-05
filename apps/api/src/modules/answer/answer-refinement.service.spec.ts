import { describe, expect, it, vi } from 'vitest';
import { AnswerService } from './answer.service';
import { AnswerContextService } from './answer-context.service';
import { AnswerParentContextService } from './answer-parent-context.service';
import { AnswerPromptService } from './answer-prompt.service';
import { AnswerGenerationService } from './answer-generation.service';
import { AnswerCitationService } from './answer-citation.service';
import { AnswerQueryRefinementService } from './answer-query-refinement.service';
import { AnswerSourceAccessService } from './answer-source-access.service';
import { source, answerOutput, refusalOutput } from './answer.fixture';
import { AnswerFailure } from './answer-failure';

function fixture() {
  const retrieval = {
    retrieve: vi
      .fn()
      .mockResolvedValueOnce({
        items: [source('a', '申请须经主管审批。')],
        graphUsed: false,
      })
      .mockResolvedValue({
        items: [source('b', '差旅报销上限为五千元。')],
        graphUsed: false,
      }),
  };
  const model = {
    generate: vi
      .fn()
      .mockResolvedValueOnce(refusalOutput())
      .mockResolvedValueOnce('{"query":"差旅报销额度上限"}')
      .mockResolvedValueOnce(
        answerOutput('上限五千元。', '差旅报销上限为五千元。', 'S2'),
      ),
  };
  const prompts = new AnswerPromptService();
  const validate = vi.fn().mockResolvedValue(undefined),
    publish = vi.fn(async (_r, _u, send) => send());
  const access = new AnswerSourceAccessService({
    validate,
    publish,
  } as any);
  const observability = {
    startAnswerTrace: () => ({}),
    recordRetrieval: vi.fn(),
    recordGrounding: vi.fn(),
    recordGeneration: vi.fn(),
    completeAnswer: vi.fn(),
    failAnswer: vi.fn(),
  };
  const service = new AnswerService(
    retrieval as any,
    new AnswerParentContextService(new AnswerContextService(prompts), {
      neighbors: async () => [],
      validate: async () => {},
    } as any),
    new AnswerGenerationService(model, prompts),
    new AnswerCitationService(),
    observability as any,
    access,
    new AnswerQueryRefinementService(model),
  );
  return { service, retrieval, model, validate, publish, observability };
}
const user = {
  id: 'u',
  role: 'MEMBER' as const,
  username: 'u',
  displayName: 'u',
  team: 't',
};
describe('refusal-driven answer recovery', () => {
  it('supplements original evidence, answers the original question, reauthorizes and publishes once', async () => {
    const { service, retrieval, model, validate, publish } = fixture();
    const result = await service.answer(
      { question: '差旅报销额度是多少？', topK: 5 },
      user,
    );
    expect(result.status).toBe('answered');
    expect(result.citations[0].sourceId).toBe('S2');
    expect(result.contexts.map((x) => x.documentId)).toEqual([
      'doc-a',
      'doc-b',
    ]);
    expect(retrieval.retrieve.mock.calls.map((x) => x[0])).toEqual([
      '差旅报销额度是多少？',
      '差旅报销额度上限',
    ]);
    expect(retrieval.retrieve.mock.calls[1][2]).toBe(user);
    expect(model.generate.mock.calls[2][0]).toContain(
      '差旅报销额度是多少？',
    );
    expect(validate).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledOnce();
  });
  it('does not regenerate when repeated retrieval supplies no new evidence', async () => {
    const { service, retrieval, model } = fixture();
    retrieval.retrieve.mockReset().mockResolvedValue({
      items: [source('a', '申请须经主管审批。')],
      graphUsed: false,
    });
    expect(
      (
        await service.answer(
          { question: '差旅报销额度是多少？', topK: 5 },
          user,
        )
      ).status,
    ).toBe('insufficient');
    expect(model.generate).toHaveBeenCalledTimes(2);
  });
  it.each(['answered', 'conflict', 'invalid-evidence'])(
    'never re-plans %s responses',
    async (kind) => {
      const { service, retrieval, model } = fixture();
      model.generate.mockReset();
      if (kind === 'answered')
        model.generate.mockResolvedValue(
          answerOutput('须审批。', '申请须经主管审批。'),
        );
      else if (kind === 'conflict')
        model.generate.mockResolvedValue(refusalOutput('conflict'));
      else model.generate.mockResolvedValue('invalid');
      await service.answer({ question: '申请审批？', topK: 5 }, user);
      expect(retrieval.retrieve).toHaveBeenCalledOnce();
      expect(model.generate).toHaveBeenCalledTimes(
        kind === 'invalid-evidence' ? 2 : 1,
      );
    },
  );
  it('preserves zero-model refusal when no authorized usable evidence exists', async () => {
    const { service, retrieval, model } = fixture();
    retrieval.retrieve
      .mockReset()
      .mockResolvedValue({ items: [], graphUsed: false });
    const result = await service.answer(
      { question: '差旅报销额度是多少？', topK: 5 },
      user,
    );
    expect(result.status).toBe('insufficient');
    expect(retrieval.retrieve).toHaveBeenCalledOnce();
    expect(model.generate).not.toHaveBeenCalled();
  });
  it('rejects new evidence if its access has changed and cleans all leases', async () => {
    const { service, model, validate, publish } = fixture();
    validate
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(
        new AnswerFailure('ANSWER_SOURCE_CHANGED', 'revoked'),
      );
    await expect(
      service.answer({ question: '差旅报销额度是多少？', topK: 5 }, user),
    ).rejects.toMatchObject({ code: 'ANSWER_SOURCE_CHANGED' });
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();
  });
  it('keeps the original lease watching during planning and cancels if a source is revoked', async () => {
    const { service, model, validate, publish } = fixture();
    model.generate
      .mockReset()
      .mockResolvedValueOnce(refusalOutput())
      .mockImplementationOnce(() => new Promise(() => {}));
    validate
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(
        new AnswerFailure('ANSWER_SOURCE_CHANGED', 'revoked'),
      );
    await expect(
      service.answer({ question: '差旅报销额度是多少？', topK: 5 }, user),
    ).rejects.toMatchObject({ code: 'ANSWER_SOURCE_CHANGED' });
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();
  });
});
