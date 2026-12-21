import { afterEach, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { parseVisionResponse } from './vision-response';
import { VisionDescriptionAdapter } from './vision-description.adapter';
const content = {
  description: '流程图',
  facts: [],
  relations: [],
  uncertain: ['箭头方向不清楚'],
};
const payload = () => ({
  model: 'provider-vision-v1',
  choices: [
    {
      finish_reason: 'stop',
      message: { content: JSON.stringify(content) },
    },
  ],
  usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
});
const settings = {
  LITELLM_BASE_URL: 'http://gateway/v1',
  LITELLM_API_KEY: 'gateway-key',
  VISION_MODEL: 'knowledge-vision',
  VISION_MODEL_REVISION: 'fixed',
};
afterEach(() => vi.unstubAllGlobals());
it('keeps the gateway alias and actual provider identity separate, along with measured usage', () => {
  expect(parseVisionResponse(payload(), 'knowledge-vision')).toMatchObject(
    {
      ...content,
      model: {
        requested: 'knowledge-vision',
        returned: 'provider-vision-v1',
      },
      usage: { totalTokens: 30 },
    },
  );
});
it.each([
  (p) => delete p.usage,
  (p) => (p.usage.total_tokens = 31),
  (p) => (p.choices[0].finish_reason = 'length'),
  (p) => (p.choices[0].message.content = 'not json'),
  (p) =>
    (p.choices[0].message.content = JSON.stringify({
      ...content,
      description: '',
    })),
  (p) => (p.model = 'http://private?key=secret'),
])('rejects unknown usage, partial and invalid outputs', (mutate) => {
  const p = payload();
  mutate(p as any);
  expect(() => parseVisionResponse(p, 'knowledge-vision')).toThrow();
});
it.each([
  [{ ...settings, LITELLM_API_KEY: '' }, Buffer.from('x'), 'image/png'],
  [settings, Buffer.alloc(4 * 1024 * 1024 + 1), 'image/png'],
  [settings, Buffer.from('x'), 'image/svg+xml'],
  [settings, Buffer.alloc(0), 'image/png'],
  [
    { ...settings, LITELLM_BASE_URL: 'http://user:pass@host' },
    Buffer.from('x'),
    'image/png',
  ],
])(
  'fails invalid configuration and input before network',
  async (config, bytes, mime) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(
      new VisionDescriptionAdapter(new ConfigService(config)).describe(
        bytes,
        mime,
      ),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  },
);
it('cancels before sending and does not retry provider errors', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response('private-provider-error', { status: 429 }),
    );
  vi.stubGlobal('fetch', fetcher);
  const adapter = new VisionDescriptionAdapter(
    new ConfigService(settings),
  );
  await expect(
    adapter.describe(Buffer.from('x'), 'image/png', AbortSignal.abort()),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  await expect(
    adapter.describe(Buffer.from('x'), 'image/png'),
  ).rejects.toThrow('Vision provider unavailable');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('Flash vision uses the same non-thinking and non-streaming request policy as paid answer evaluations', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      Response.json({ ...payload(), model: 'deepseek-flash' }),
    );
  vi.stubGlobal('fetch', fetcher);
  await new VisionDescriptionAdapter(
    new ConfigService({ ...settings, VISION_MODEL: 'deepseek-flash' }),
  ).describe(Buffer.from('pixels'), 'image/png');
  const body = JSON.parse(fetcher.mock.calls[0][1].body);
  expect(body.thinking).toEqual({ type: 'disabled' });
  expect(body.stream).toBe(false);
});

it('requests visibly supported measurements and preserves empty cells and ambiguous connections', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json(payload()));
  vi.stubGlobal('fetch', fetcher);
  await new VisionDescriptionAdapter(new ConfigService(settings)).describe(
    Buffer.from('pixels'),
    'image/png',
  );
  const body = JSON.parse(fetcher.mock.calls[0][1].body);
  const prompt = body.messages[0].content;
  expect(prompt).toContain('Keep any numeric proportion uncertain');
  expect(prompt).toContain('aligns with a labeled tick');
  expect(prompt).toContain(
    'put the series, horizontal-axis position, and vertical-axis reading with units in the same fact',
  );
  expect(prompt).toContain(
    'state the approximate axis value when visually supported',
  );
  expect(prompt).toContain('give the supported interval');
  expect(prompt).toContain('name the approximate midpoint value or date');
  expect(prompt).toContain('Do not apply this on a categorical axis');
  expect(prompt).toContain('empty cell from an unreadable one');
  expect(prompt).toContain('put any ambiguous connection in uncertain');
});
