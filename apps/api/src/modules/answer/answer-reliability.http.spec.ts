import { JwtService } from '@nestjs/jwt';
import { AnswerFeedbackReceiptService } from '../answer-feedback/answer-feedback-receipt.service';
import { AnswerParentContextService } from './answer-parent-context.service';
import { AnswerSourceAccessService } from './answer-source-access.service';
import { AnswerFailure } from './answer-failure';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AnswerController } from './answer.controller';
import { AnswerRequestBudgetService } from './answer-request-budget.service';
import { AnswerService } from './answer.service';
import { AnswerGenerationService } from './answer-generation.service';
import { AnswerPromptService } from './answer-prompt.service';
import { AnswerContextService } from './answer-context.service';
import { AnswerCitationService } from './answer-citation.service';
import { ChatModelService } from './chat-model.service';
import { answerOutput, source, refusalOutput } from './answer.fixture';
import { RecallUnavailable } from '../rag/recall-unavailable';
import { HybridSearchService } from '../search/hybrid-search.service';
import { HybridRerankService } from '../retrieval/rerank/hybrid-rerank.service';
import { AnswerRetrievalService } from './answer-retrieval.service';
import { GraphIntentService } from './graph-intent.service';

const apps: INestApplication[] = [];
const servers: Server[] = [];
const facts = [source('a', '申请需要主管审批。')];
const completion = (content: string, reason = 'stop') => ({
  id: 'test-completion',
  object: 'chat.completion',
  created: 1,
  model: 'test-model',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content },
      finish_reason: reason,
    },
  ],
});
type Reply = {
  disconnect?: boolean;
  status?: number;
  content?: string;
  finish?: string;
  headers?: Record<string, string>;
  hang?: boolean;
};

async function fixture(
  replies: Reply[],
  retrieve: AnswerRetrievalService['retrieve'] = async () => ({
    items: facts,
    graphUsed: false,
  }),
) {
  let calls = 0;
  let abortedCalls = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _ of req) {
      /* consume real SDK request */
    }
    calls++;
    res.on('close', () => {
      if (!res.writableFinished) abortedCalls++;
    });
    const reply = replies.shift() ?? { status: 500 };
    if (reply.hang) return;
    if (reply.disconnect) {
      res.destroy();
      return;
    }
    res.writeHead(reply.status ?? 200, {
      'content-type': 'application/json',
      ...reply.headers,
    });
    res.end(
      JSON.stringify(
        reply.status && reply.status !== 200
          ? {
              error: {
                message: 'secret-test-key private-url sensitive-document',
                type: 'api_error',
              },
            }
          : completion(reply.content ?? '', reply.finish),
      ),
    );
  });
  servers.push(upstream);
  await new Promise<void>((resolve) =>
    upstream.listen(0, '127.0.0.1', resolve),
  );
  const model = new ChatModelService(
    new ConfigService({
      CHAT_MODEL_PROVIDER: 'deepseek',
      DEEPSEEK_API_KEY: 'secret-test-key',
      DEEPSEEK_BASE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`,
    }),
  );
  const prompts = new AnswerPromptService();
  const events: Array<{ type: string; metadata?: unknown }> = [];
  const observability = {
    startAnswerTrace: () => ({ startedAt: Date.now() }),
    recordRetrieval: () => {},
    recordGrounding: () => {},
    recordGeneration: () => {},
    completeAnswer: (_trace: unknown, _output: unknown, metadata: unknown) =>
      events.push({ type: 'complete', metadata }),
    failAnswer: (_trace: unknown, _error: unknown, metadata: unknown) =>
      events.push({ type: 'failure', metadata }),
  };
  let sourceChanged = false;
  const validate = async () => {
    if (sourceChanged)
      throw new AnswerFailure('ANSWER_SOURCE_CHANGED', 'changed');
  };
  const service = new AnswerService(
    { retrieve } as any,
    new AnswerParentContextService(new AnswerContextService(prompts), {
      neighbors: async () => [],
    } as any),
    new AnswerGenerationService(model, prompts),
    new AnswerCitationService(),
    observability as any,
    new AnswerSourceAccessService({
      validate,
      publish: async (_r: unknown, _u: unknown, send: () => void) => {
        await validate();
        send();
      },
    } as any),
  );
  // Vitest's TS transform omits decorator type metadata; Nest build emits it.
  Reflect.defineMetadata(
    'design:paramtypes',
    [AnswerService, AnswerRequestBudgetService, AnswerFeedbackReceiptService],
    AnswerController,
  );
  const module = await Test.createTestingModule({
    controllers: [AnswerController],
    providers: [
      { provide: AnswerService, useValue: service },
      {
        provide: AnswerFeedbackReceiptService,
        useValue: new AnswerFeedbackReceiptService(
          new JwtService({ secret: 'fixture-answer-reliability-only' }),
        ),
      },
      {
        provide: AnswerRequestBudgetService,
        useValue: { reserve: async () => {} },
      },
    ],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  app.use(
    (
      request: { user?: { id: string } },
      _response: unknown,
      next: () => void,
    ) => {
      request.user = { id: 'fixture-user' };
      next();
    },
  );
  apps.push(app);
  await app.listen(0, '127.0.0.1');
  return {
    revoke: () => {
      sourceChanged = true;
    },
    calls: () => calls,
    abortedCalls: () => abortedCalls,
    events,
    url: await app.getUrl(),
  };
}
async function ask(f: Awaited<ReturnType<typeof fixture>>) {
  const response = await fetch(f.url + '/rag/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: '申请需要谁审批？', topK: 5 }),
  });
  return {
    status: response.status,
    body: await response.json(),
    retryAfter: response.headers.get('retry-after'),
    requestId: response.headers.get('x-request-id'),
  };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        }),
    ),
  );
});

describe('answer fault injection over actual Nest HTTP and model SDK', () => {
  it('stops generation after source revocation and returns no answer, contexts or citations', async () => {
    const f = await fixture([{ hang: true }]);
    const pending = ask(f);
    const wait = async (check: () => boolean) => {
      const end = Date.now() + 3000;
      while (!check()) {
        if (Date.now() > end)
          throw new Error('source cancellation not observed');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    await wait(() => f.calls() === 1);
    f.revoke();
    const result = await pending;
    expect(result).toMatchObject({
      status: 409,
      body: { code: 'ANSWER_SOURCE_CHANGED', retryable: false },
    });
    expect(result.body).not.toHaveProperty('answer');
    expect(result.body).not.toHaveProperty('contexts');
    expect(result.body).not.toHaveProperty('citations');
    await wait(() => f.abortedCalls() === 1);
    await new Promise((resolve) => setTimeout(resolve, 550));
    expect(f.calls()).toBe(1);
    expect(f.events).toEqual([
      {
        type: 'failure',
        metadata: expect.objectContaining({
          modelCalls: 1,
          transportRetries: 0,
        }),
      },
    ]);
  });

  it('closes the upstream SDK connection on client disconnect and isolates another request', async () => {
    const f = await fixture([
      { hang: true },
      { content: answerOutput('需主管审批。', '申请需要主管审批。') },
    ]);
    const caller = new AbortController();
    const disconnected = fetch(f.url + '/rag/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: '申请需要谁审批？', topK: 5 }),
      signal: caller.signal,
    }).catch((e) => e);
    const wait = async (check: () => boolean) => {
      const start = performance.now();
      while (!check()) {
        if (performance.now() - start > 2000)
          throw new Error('HTTP cancellation not observed');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    await wait(() => f.calls() === 1);
    // The second request succeeds while the first upstream is still pending.
    expect(await ask(f)).toMatchObject({
      status: 201,
      body: { status: 'answered' },
    });
    caller.abort();
    expect((await disconnected).name).toBe('AbortError');
    await wait(() => f.abortedCalls() === 1 && f.events.length === 2);
    expect(f.calls()).toBe(2);
    expect(f.events.filter((e) => e.type === 'failure')).toEqual([
      {
        type: 'failure',
        metadata: expect.objectContaining({
          modelCalls: 1,
          transportRetries: 0,
        }),
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 550));
    expect(f.calls()).toBe(2);
    expect(f.events).toHaveLength(2);
  }, 10000);

  it('recovers a 503 and returns the same validated evidence rather than a refusal', async () => {
    const f = await fixture([
      { status: 503 },
      { content: answerOutput('需主管审批。', '申请需要主管审批。') },
    ]);
    const result = await ask(f);
    expect(result.status).toBe(201);
    expect(result.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.body).toMatchObject({
      status: 'answered',
      answer: '需主管审批。 [S1]',
    });
    expect(result.body.citations).toHaveLength(1);
    expect(f.calls()).toBe(2);
    expect(f.events).toEqual([
      {
        type: 'complete',
        metadata: expect.objectContaining({
          modelCalls: 2,
          transportRetries: 1,
        }),
      },
    ]);
  });

  it.each([
    [401, 503, 'MODEL_CONFIGURATION_ERROR', false, 1],
    [402, 503, 'MODEL_PAYMENT_REQUIRED', false, 1],
    [429, 503, 'MODEL_RATE_LIMITED', true, 2],
    [500, 503, 'MODEL_UNAVAILABLE', true, 1],
    [503, 503, 'MODEL_UNAVAILABLE', true, 2],
    [504, 504, 'MODEL_TIMEOUT', true, 1],
  ])(
    'serializes upstream %s as a safe explicit failure',
    async (upstream, status, code, retryable, calls) => {
      const f = await fixture([{ status: upstream }, { status: upstream }]);
      const result = await ask(f);
      expect(result.status).toBe(status);
      expect(result.requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(result.body).toMatchObject({
        statusCode: status,
        code,
        retryable,
        message: expect.any(String),
      });
      expect(result.body).not.toHaveProperty('answer');
      expect(result.body).not.toHaveProperty('status', 'insufficient');
      expect(JSON.stringify(result)).not.toMatch(
        /secret-test-key|private-url|sensitive-document/,
      );
      expect(f.calls()).toBe(calls);
      expect(f.events).toHaveLength(1);
      expect(f.events[0].type).toBe('failure');
    },
  );

  it('keeps payment rejection distinct from temporary unavailability and allows the next request after account recovery', async () => {
    const f = await fixture([
      { status: 402, headers: { 'retry-after': '1' } },
      { content: answerOutput('需主管审批。', '申请需要主管审批。') },
    ]);
    const rejected = await ask(f);
    expect(rejected).toMatchObject({
      status: 503,
      body: { code: 'MODEL_PAYMENT_REQUIRED', retryable: false },
      retryAfter: null,
    });
    expect(rejected.body.message).toContain('计费');
    expect(f.calls()).toBe(1);
    expect(await ask(f)).toMatchObject({
      status: 201,
      body: { status: 'answered' },
    });
    expect(f.calls()).toBe(2);
  });

  it('recovers a reset connection through the actual SDK cause chain', async () => {
    const f = await fixture([
      { disconnect: true },
      { content: answerOutput('需主管审批。', '申请需要主管审批。') },
    ]);
    expect(await ask(f)).toMatchObject({
      status: 201,
      body: { status: 'answered' },
    });
    expect(f.calls()).toBe(2);
  });

  it('respects a service-unavailable Retry-After rather than retrying too early', async () => {
    const f = await fixture([
      { status: 503, headers: { 'retry-after': '60' } },
    ]);
    expect(await ask(f)).toMatchObject({
      status: 503,
      retryAfter: '60',
      body: { code: 'MODEL_UNAVAILABLE' },
    });
    expect(f.calls()).toBe(1);
  });

  it('passes a long Retry-After to the caller without automatic retries', async () => {
    const f = await fixture([
      { status: 429, headers: { 'retry-after': '60' } },
    ]);
    expect(await ask(f)).toMatchObject({
      status: 503,
      retryAfter: '60',
      body: { code: 'MODEL_RATE_LIMITED' },
    });
    expect(f.calls()).toBe(1);
  });

  it('recovers short rate limiting through the real SDK', async () => {
    const f = await fixture([
      { status: 429, headers: { 'retry-after': '0.05' } },
      { content: answerOutput('需主管审批。', '申请需要主管审批。') },
    ]);
    expect(await ask(f)).toMatchObject({
      status: 201,
      body: { status: 'answered' },
    });
    expect(f.calls()).toBe(2);
  });

  it.each([
    [{ content: '', finish: 'stop' }, 'MODEL_INVALID_RESPONSE'],
    [{ content: 'partial answer', finish: 'length' }, 'MODEL_OUTPUT_LIMIT'],
  ])(
    'returns invalid model content as a service failure without transport recovery',
    async (reply, code) => {
      const f = await fixture([reply]);
      expect(await ask(f)).toMatchObject({ status: 502, body: { code } });
      expect(f.calls()).toBe(1);
    },
  );

  it('keeps a genuine model refusal as a normal answer response', async () => {
    const f = await fixture([{ content: refusalOutput() }]);
    expect(await ask(f)).toMatchObject({
      status: 201,
      body: { status: 'insufficient', citations: [], contexts: [] },
    });
    expect(f.calls()).toBe(1);
  });

  it('returns a retrieval outage as 503 without generating an answer', async () => {
    const f = await fixture([], async () => {
      throw new RecallUnavailable(new Error('private upstream details'));
    });
    expect(await ask(f)).toMatchObject({
      status: 503,
      body: {
        statusCode: 503,
        code: 'RETRIEVAL_UNAVAILABLE',
        message: 'Search dependencies temporarily unavailable',
      },
    });
    expect(f.calls()).toBe(0);
  });

  it('generates an answer from keyword evidence after semantic recall stalls', async () => {
    const search = new HybridSearchService(
      {
        searchKeywordChunks: async () => ({
          items: [
            {
              chunkId: 'chunk-a',
              documentId: 'doc-a',
              documentVersion: 1,
              chunkIndex: 0,
              content: '申请需要主管审批。',
              score: 1,
              document: {
                title: '审批流程',
                category: null,
                team: null,
                tags: [],
              },
            },
          ],
        }),
        search: () => new Promise<never>(() => {}),
      } as any,
      {
        rerank: async (_query, candidates) => candidates,
      } as HybridRerankService,
    );
    const retrieval = new AnswerRetrievalService(
      search,
      { search: async () => ({ items: [] }) } as any,
      new GraphIntentService(),
    );
    const f = await fixture(
      [{ content: answerOutput('需主管审批。', '申请需要主管审批。') }],
      retrieval.retrieve.bind(retrieval),
    );
    expect(await ask(f)).toMatchObject({
      status: 201,
      body: {
        status: 'answered',
        contexts: [{ documentId: 'doc-a', sourceType: 'keyword' }],
      },
    });
    expect(f.calls()).toBe(1);
  }, 10000);
});
