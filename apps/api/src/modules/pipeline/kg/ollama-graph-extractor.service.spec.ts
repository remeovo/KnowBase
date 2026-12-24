import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';

const { invoke, construct } = vi.hoisted(() => ({
  invoke: vi.fn(),
  construct: vi.fn(),
}));

vi.mock('@langchain/ollama', () => ({
  ChatOllama: class ChatOllama {
    constructor(options: unknown) {
      construct(options);
    }
    invoke = invoke;
  },
}));

import { OllamaGraphExtractorService } from './ollama-graph-extractor.service';
import { GraphExtractionParseError } from './graph-extractor.types';

describe('OllamaGraphExtractorService', () => {
  it('fingerprints explicit model revisions, extraction settings and prompts without exposing endpoints', () => {
    const make = (settings = {}) =>
      new OllamaGraphExtractorService(new ConfigService(settings));
    expect(make().fingerprint).toBeUndefined();
    const config = {
      OLLAMA_KG_MODEL_REVISION: 'sha256:model-v1',
      OLLAMA_BASE_URL: 'https://user:secret@example.org',
    };
    const first = make(config).fingerprint;
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).toBe(make(config).fingerprint);
    expect(first).not.toBe(
      make({ ...config, OLLAMA_KG_SEED: '1' }).fingerprint,
    );
    expect(first).not.toBe(
      make({ ...config, OLLAMA_KG_MODEL_REVISION: 'sha256:model-v2' })
        .fingerprint,
    );
    expect(first).not.toBe(
      make({ ...config, OLLAMA_KG_MAX_OUTPUT_TOKENS: '1024' }).fingerprint,
    );
    expect(first).not.toBe(
      make({ ...config, OLLAMA_KG_SPLIT_ON_OVERFLOW: 'true' }).fingerprint,
    );
    expect(first).not.toBe(
      make({ ...config, OLLAMA_KG_PROSE_ONLY: 'true' }).fingerprint,
    );
  });
  it.each([
    ['OLLAMA_KG_MAX_OUTPUT_TOKENS', '-1'],
    ['OLLAMA_KG_MAX_OUTPUT_TOKENS', '8193'],
    ['OLLAMA_KG_TIMEOUT_MS', '0'],
    ['OLLAMA_KG_TIMEOUT_MS', '120001'],
    ['OLLAMA_KG_SPLIT_ON_OVERFLOW', 'yes'],
    ['OLLAMA_KG_PROSE_ONLY', 'yes'],
  ])('rejects invalid %s before sending requests', (key, value) => {
    expect(
      () =>
        new OllamaGraphExtractorService(new ConfigService({ [key]: value })),
    ).toThrow(key);
  });
  it('requests the graph response schema and includes it in upgrade compatibility', async () => {
    const modelRevision = 'sha256:model-v1';
    const service = new OllamaGraphExtractorService(
      new ConfigService({ OLLAMA_KG_MODEL_REVISION: modelRevision }),
    );
    const [{ format, numPredict, maxRetries }] = construct.mock.lastCall!;
    expect(numPredict).toBe(768);
    expect(maxRetries).toBe(0);
    expect(format).toEqual({
      type: 'object',
      required: ['entities', 'relations'],
      additionalProperties: false,
      properties: {
        entities: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'type'],
            properties: { name: { type: 'string' }, type: { type: 'string' } },
          },
        },
        relations: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['source', 'target', 'type'],
            properties: {
              source: { type: 'string' },
              target: { type: 'string' },
              type: { type: 'string' },
            },
          },
        },
      },
    });
    invoke.mockResolvedValueOnce({
      content: '{"entities":[],"relations":[]}',
      response_metadata: { done: true, done_reason: 'stop' },
    });
    await expect(service.extract('')).resolves.toEqual({
      entities: [],
      relations: [],
    });
    const [prompt] = invoke.mock.lastCall!;
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          'http://localhost:11434',
          'qwen2.5:0.5b',
          modelRevision,
          0,
          42,
          prompt,
          format,
          numPredict,
          'graph-normalization-v1',
          'table-location-mentions-v1',
          'ollama-complete-response-v1',
        ]),
      )
      .digest('hex');
    expect(service.fingerprint).toBe(fingerprint);
  });

  it('parses JSON returned inside a model code fence', async () => {
    invoke.mockResolvedValueOnce({
      content:
        '```json\n{"entities":[{"name":"KnowBase","type":"产品"}],"relations":[]}\n```',
      response_metadata: { done: true },
    });
    const service = new OllamaGraphExtractorService({
      get: vi.fn((_key: string, fallback: unknown) => fallback),
    } as any);

    await expect(service.extract('# KnowBase')).resolves.toEqual({
      entities: [{ name: 'KnowBase', type: '产品' }],
      relations: [],
    });
    expect(invoke).toHaveBeenCalledWith(expect.stringContaining('# KnowBase'));
  });

  it.each([
    ['missing JSON', '无法抽取'],
    ['malformed JSON', '{"entities":[,],"relations":[]}'],
    ['missing arrays', '{"entities":[]}'],
    ['incorrect arrays', '{"entities":{},"relations":[]}'],
  ])(
    'rejects %s without producing a successful empty graph',
    async (_label, content) => {
      invoke.mockResolvedValueOnce({
        content,
        response_metadata: { done: true },
      });
      const service = new OllamaGraphExtractorService(new ConfigService());

      await expect(service.extract('text')).rejects.toThrow(
        GraphExtractionParseError,
      );
    },
  );

  it('rejects a response terminated by the model output limit', async () => {
    invoke.mockResolvedValueOnce({
      content: '{"entities":[],"relations":[]}',
      response_metadata: { done_reason: 'length' },
    });
    const service = new OllamaGraphExtractorService(new ConfigService());

    await expect(service.extract('text')).rejects.toThrow(
      'ended at the output limit',
    );
  });
  it('uses the same capped model for the two original-source pieces only when enabled', async () => {
    const first = 'Upstream sends work to Relay. '.repeat(8).trim();
    const second = 'Relay sends work to Downstream. '.repeat(8).trim();
    const whole = `${first}\n\n${second}`;
    const result = {
      entities: [{ name: 'Relay', type: 'service' }],
      relations: [],
    };
    invoke.mockClear();
    invoke
      .mockResolvedValueOnce({
        content: '',
        response_metadata: { done_reason: 'length' },
      })
      .mockResolvedValueOnce({
        content: JSON.stringify(result),
        response_metadata: { done: true },
      })
      .mockResolvedValueOnce({
        content: '{"entities":[],"relations":[]}',
        response_metadata: { done: true },
      });
    const service = new OllamaGraphExtractorService(
      new ConfigService({ OLLAMA_KG_SPLIT_ON_OVERFLOW: 'true' }),
    );
    await expect(service.extract(whole)).resolves.toEqual(result);
    expect(
      invoke.mock.calls.map(([prompt]) => prompt.split('Markdown 文本：\n')[1]),
    ).toEqual([whole, `${first}\n\n`, second]);
    expect(construct.mock.lastCall?.[0]).toMatchObject({
      numPredict: 768,
      maxRetries: 0,
    });
  });
  it('rejects a stream that ends without completion even if it contained valid JSON', async () => {
    invoke.mockResolvedValueOnce({
      content: '{"entities":[],"relations":[]}',
      response_metadata: { done: false },
    });
    const service = new OllamaGraphExtractorService(new ConfigService());
    await expect(service.extract('text')).rejects.toThrow(
      'lacked its completion marker',
    );
  });
  it('only skips a fenced example when the prose policy is enabled', async () => {
    const chunk = '# Example\n\n```sh\nexample command\n```';
    invoke.mockClear();
    const filtered = new OllamaGraphExtractorService(
      new ConfigService({ OLLAMA_KG_PROSE_ONLY: 'true' }),
    );
    await expect(filtered.extract(chunk)).resolves.toEqual({
      entities: [],
      relations: [],
    });
    expect(invoke).not.toHaveBeenCalled();
    invoke.mockResolvedValueOnce({
      content: '{"entities":[],"relations":[]}',
      response_metadata: { done: true },
    });
    await new OllamaGraphExtractorService(new ConfigService()).extract(chunk);
    expect(invoke).toHaveBeenCalledWith(
      expect.stringContaining('example command'),
    );
  });
});
