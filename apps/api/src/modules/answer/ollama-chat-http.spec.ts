import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OllamaChatModelService } from './ollama-chat-model.service';
import { OllamaGraphExtractorService } from '../pipeline/kg/ollama-graph-extractor.service';
import { runWithAnswerDeadline } from './answer-execution';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((r) => {
          s.close(() => r());
          s.closeAllConnections();
        }),
    ),
  );
});
async function start(
  content: string,
  reason = 'stop',
  options: Record<string, unknown> = {},
) {
  const requests: any[] = [];
  let disconnected = false;
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const p of req) text += p;
    const body = JSON.parse(text);
    requests.push({ path: req.url, body });
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    const payload =
      JSON.stringify({
        model: body.model,
        created_at: '2026-12-04T00:00:00Z',
        message: { role: 'assistant', content },
        done: reason !== 'hang',
        done_reason: reason,
        prompt_eval_count: 12,
        eval_count: 8,
      }) + '\n';
    if (reason === 'hang') {
      res.on('close', () => {
        disconnected = !res.writableFinished;
      });
      res.write(payload);
    } else {
      res.end(payload);
    }
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    requests,
    disconnected: () => disconnected,
    config: new ConfigService({
      OLLAMA_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      ...options,
    }),
  };
}
describe('upgraded Ollama SDK over actual local HTTP', () => {
  it('keeps local chat model, context, seed, output and final text', async () => {
    const { config, requests } = await start('答案。');
    expect(await new OllamaChatModelService(config).generate('问题')).toBe(
      '答案。',
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      path: '/api/chat',
      body: {
        model: 'qwen2.5:7b',
        options: {
          seed: 42,
          temperature: 0,
          num_ctx: 32768,
          num_predict: 4096,
        },
      },
    });
  });
  it('sends the KG schema and output limit without changing the extracted facts', async () => {
    const graph = {
      entities: [
        { name: 'RAG', type: '技术' },
        { name: 'Ollama', type: '工具' },
      ],
      relations: [{ source: 'RAG', target: 'Ollama', type: '使用' }],
    };
    const { config, requests } = await start(JSON.stringify(graph), 'stop', {
      OLLAMA_KG_MAX_OUTPUT_TOKENS: 256,
    });
    expect(
      await new OllamaGraphExtractorService(config).extract('RAG使用Ollama。'),
    ).toEqual(graph);
    expect(requests[0].body.format).toMatchObject({
      type: 'object',
      required: ['entities', 'relations'],
      additionalProperties: false,
    });
    expect(requests[0].body.model).toBe('qwen2.5:0.5b');
    expect(requests[0].body.options.num_predict).toBe(256);
  });
  it('aborts a stalled KG stream at the transport without retrying or accepting partial JSON', async () => {
    const { config, requests, disconnected } = await start(
      '{"entities":[],"relations":[]}',
      'hang',
      { OLLAMA_KG_TIMEOUT_MS: 500 },
    );
    const service = new OllamaGraphExtractorService(config);
    await expect(service.extract('A source block')).rejects.toMatchObject({
      name: 'GraphExtractionTimeoutError',
    });
    await vi.waitFor(() => expect(disconnected()).toBe(true));
    expect(requests).toHaveLength(1);
  });
  it('keeps truncation as failure and cancels before sending after caller abort', async () => {
    const { config, requests } = await start('prefix', 'length');
    await expect(
      new OllamaChatModelService(config).generate('x'),
    ).rejects.toMatchObject({ code: 'MODEL_OUTPUT_LIMIT' });
    const controller = new AbortController();
    controller.abort();
    await expect(
      runWithAnswerDeadline(
        () => new OllamaChatModelService(config).generate('x'),
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'ANSWER_CANCELLED' });
    expect(requests).toHaveLength(1);
  });
});
