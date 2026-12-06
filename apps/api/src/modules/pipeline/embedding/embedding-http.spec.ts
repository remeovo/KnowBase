import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { EmbeddingService } from './embedding.service';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});
async function fixture(provider: string, status = 200, stallFirst = false) {
  const requests: Array<{ path: string; body: any }> = [];
  let onStalledRequest: () => void = () => {};
  let onDisconnect: () => void = () => {};
  const stalledRequest = new Promise<void>((resolve) => {
    onStalledRequest = resolve;
  });
  const disconnected = new Promise<void>((resolve) => {
    onDisconnect = resolve;
  });
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    const body = JSON.parse(text);
    requests.push({ path: req.url!, body });
    if (stallFirst && requests.length === 1) {
      res.once('close', onDisconnect);
      onStalledRequest();
      return;
    }
    res.writeHead(status, { 'content-type': 'application/json' });
    if (status !== 200) {
      res.end(JSON.stringify({ error: { message: 'fixture unavailable' } }));
      return;
    }
    const input = Array.isArray(body.input) ? body.input : [body.input];
    res.end(
      JSON.stringify(
        provider === 'openai'
          ? {
              object: 'list',
              data: input.map((_, i) => ({
                object: 'embedding',
                index: i,
                embedding: [1, 0],
              })),
              model: 'text-embedding-3-small',
              usage: { prompt_tokens: 1, total_tokens: 1 },
            }
          : { model: 'fixture', embeddings: input.map(() => [1, 0]) },
      ),
    );
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = new ConfigService({
    EMBEDDING_PROVIDER: provider,
    RAG_EMBEDDING_DIMENSIONS: 2,
    RAG_EMBEDDING_CONCURRENCY: 1,
    OPENAI_API_KEY: 'fixture-key',
    OPENAI_BASE_URL: endpoint + '/v1',
    OLLAMA_BASE_URL: endpoint,
    OLLAMA_EMBEDDING_MODEL: 'fixture',
    EMBEDDING_MODEL_REVISION: 'fixed-revision',
    EMBEDDING_DOCUMENT_PREFIX: 'document: ',
    EMBEDDING_QUERY_PREFIX: 'query: ',
  });
  return {
    requests,
    service: new EmbeddingService(config),
    endpoint,
    stalledRequest,
    disconnected,
  };
}
describe('upgraded embedding adapters over actual local HTTP', () => {
  it.each(['openai', 'ollama'])(
    'preserves %s batch, prefixes, vector order, dimensionality and space fingerprint',
    async (provider) => {
      const { service, requests, endpoint } = await fixture(provider);
      expect(
        await service.embedDocuments(['正文一\n第二行', '正文二']),
      ).toEqual([
        [1, 0],
        [1, 0],
      ]);
      expect(await service.embedQuery('问题')).toEqual([1, 0]);
      expect(requests).toHaveLength(2);
      expect(requests[0].path).toBe(
        provider === 'openai' ? '/v1/embeddings' : '/api/embed',
      );
      expect(requests[0].body.input).toEqual([
        'document: 正文一\n第二行',
        'document: 正文二',
      ]);
      expect(requests[1].body.input).toEqual(
        provider === 'openai' ? 'query: 问题' : ['query: 问题'],
      );
      if (provider === 'openai') expect(requests[0].body.dimensions).toBe(2);
      else expect(requests[0].body.truncate).toBe(false);
      const expected = createHash('sha256')
        .update(
          JSON.stringify([
            provider,
            endpoint + (provider === 'openai' ? '/v1' : ''),
            provider === 'openai' ? 'text-embedding-3-small' : 'fixture',
            'fixed-revision',
            2,
            'task-prefix-v2',
            'document: ',
            'query: ',
          ]),
        )
        .digest('hex');
      expect(service.fingerprint).toBe(expected);
    },
  );
  it.each(['openai', 'ollama'])(
    'keeps %s provider failures explicit without SDK retry',
    async (provider) => {
      const { service, requests } = await fixture(provider, 500);
      await expect(service.embedQuery('q')).rejects.toThrow();
      expect(requests).toHaveLength(1);
    },
  );

  it.each(['openai', 'ollama'])(
    'cancels an in-flight %s query while a queued query succeeds',
    async (provider) => {
      const { service, stalledRequest, disconnected } = await fixture(
        provider,
        200,
        true,
      );
      const controller = new AbortController();
      const cancelled = expect(
        service.embedQuery('stalled', controller.signal),
      ).rejects.toThrow();
      await stalledRequest;
      const next = expect(
        service.embedQuery('next', new AbortController().signal),
      ).resolves.toEqual([1, 0]);
      controller.abort();
      await Promise.all([cancelled, disconnected, next]);
    },
  );
});
