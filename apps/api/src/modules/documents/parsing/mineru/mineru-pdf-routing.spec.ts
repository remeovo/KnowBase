import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import JSZip from 'jszip';
import { MineruParser } from './mineru.parser';
import { evidenceManifest } from '../../evidence/evidence-manifest';
import { FileParserService } from '../file-parser.service';
import { FileParserContext } from '../file-parser.types';

vi.mock('pdf-parse', () => ({
  default: createRequire(import.meta.url)('pdf-parse'),
}));

const { pdf } = require('../../../../../test/ingestion/fixtures.cjs');
const bytes = pdf([[], []]);
const image = 'images/page_1_image_0.png';
const originalPages = [
  {
    page_idx: 0,
    blocks: [{ type: 'text', content: 'Existing baseline value' }],
  },
  { page_idx: 1, blocks: [{ type: 'image', image_source: image }] },
];

async function archive(
  tier: string,
  mode: string,
  pages: unknown[],
  full: boolean,
  images = full ? [image] : [],
) {
  const structure = {
    is_full_document: full,
    metadata: { producer: { version: '4.2.3' } },
    extensions: { mineru: { tier, parse_mode: mode } },
    pages,
  };
  const zip = new JSZip();
  zip.file('structured_content.json', JSON.stringify(structure));
  zip.file(
    'middle_json.json',
    JSON.stringify({
      schema: 'docvortex.middle',
      schema_version: '2.0',
      ...structure,
    }),
  );
  zip.file('markdown.md', '# MinerU raw');
  for (const path of images) zip.file(path, Buffer.from('scan'));
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer' }));
}

type Failure =
  'rebase' | 'transport' | 'storage' | 'standard-image' | 'standard-rebase';

function defaultCaptures(failure?: Failure) {
  return Promise.all([
    archive('flash', 'txt', originalPages, true),
    archive(
      'flash',
      'ocr',
      [
        {
          page_idx: failure === 'rebase' ? 0 : 1,
          blocks: [
            { type: 'text', content: 'Recovered original fact' },
            { type: 'table', content: 'Table structure needs review' },
          ],
        },
      ],
      false,
    ),
    archive(
      'standard',
      'ocr',
      [
        {
          page_idx: failure === 'standard-rebase' ? 0 : 1,
          blocks:
            failure === 'standard-image'
              ? [{ type: 'image', image_source: image }]
              : [{ type: 'text', content: 'Standard alternative reading' }],
        },
      ],
      false,
      failure === 'standard-image' ? [image] : [],
    ),
  ]);
}

async function run(
  routing: string,
  failure?: Failure,
  input = bytes,
  captures = defaultCaptures(failure),
) {
  const zip = await captures;
  const calls: Array<{
    tier: string;
    ocr_mode: string;
    files: { page_range?: string }[];
  }> = [];
  const fetcher = vi.fn(async (target: URL, init: RequestInit) => {
    const path = target.pathname;
    if (init.method === 'POST' && path.endsWith('/cancel'))
      return Response.json({});
    if (init.method === 'POST') {
      calls.push(JSON.parse(String(init.body)));
      return Response.json({
        task_id: String(calls.length - 1),
        files: [{ status: 'completed' }],
      });
    }
    const index = Number(path.split('/').at(-1));
    if (path.startsWith('/v1/tasks/'))
      return Response.json({
        files: [
          {
            status: 'completed',
            result_url: `http://mineru/results/${index}`,
          },
        ],
      });
    if (index === 2 && failure === 'transport')
      return new Response(null, { status: 503 });
    return new Response(zip[index]);
  });
  vi.stubGlobal('fetch', fetcher);
  const onRemoteTask = vi.fn(async () => undefined);
  const saved: string[] = [];
  const config = new ConfigService({
    MINERU_BASE_URL: 'http://mineru',
    MINERU_TIER: 'advanced',
    MINERU_PDF_PAGE_ROUTING: routing,
  });
  const parser = new MineruParser(config);
  const uploadAsset: FileParserContext['uploadAsset'] = async (asset) => {
    if (failure === 'storage' && asset.contentType === 'application/zip')
      throw new Error('storage down');
    saved.push(asset.fileName);
    return {
      type: asset.type ?? 'attachment',
      objectKey: asset.fileName,
      url: `/asset/${asset.fileName}`,
    };
  };
  const execution = { onRemoteTask };
  const uploader = {
    upload: vi.fn((_doc, asset) => uploadAsset(asset)),
    discard: vi.fn(),
  };
  const unused = { parse: vi.fn() } as any;
  const files = new FileParserService(
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    uploader as any,
    parser,
    config,
  );
  const result = files.parse(input, 'test.pdf', 'test', execution);
  return { result, calls, fetcher, onRemoteTask, saved, uploader };
}

afterEach(() => vi.unstubAllGlobals());

it('repairs the original page and stores separate Standard evidence for review', async () => {
  const { result, calls, onRemoteTask, saved } = await run('standard');
  const parsed = await result;
  expect(
    calls.map((call) => [
      call.tier,
      call.ocr_mode,
      call.files[0].page_range,
    ]),
  ).toEqual([
    ['flash', 'auto', undefined],
    ['flash', 'ocr', '2'],
    ['standard', 'ocr', '2'],
  ]);
  expect(onRemoteTask).toHaveBeenCalledExactlyOnceWith('0');
  expect(parsed.provenance?.ocrRetryPages).toBe('2');
  expect(parsed.blocks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        text: 'Existing baseline value',
        source: expect.objectContaining({ page: 1 }),
      }),
      expect.objectContaining({
        text: 'Recovered original fact',
        source: expect.objectContaining({ page: 2 }),
      }),
    ]),
  );
  expect(parsed.markdown).not.toContain('Standard alternative reading');
  expect(parsed.ready).toBe(false);
  expect(parsed.evidence).toContainEqual(
    expect.objectContaining({
      kind: 'pdf_parse_candidate',
      source: { page: 2 },
      text: 'Standard alternative reading',
    }),
  );
  expect(saved).toEqual([
    'mineru-structure.json',
    'mineru-standard-ocr.zip',
  ]);
  expect(
    evidenceManifest(
      parsed.evidence!,
      parsed.assets.map(({ objectKey }) => objectKey),
    ).count,
  ).toBe(1);
});

it('applies only Flash OCR in ocr mode', async () => {
  const { result, calls } = await run('ocr');
  const parsed = await result;
  expect(calls.map(({ tier, ocr_mode }) => [tier, ocr_mode])).toEqual([
    ['flash', 'auto'],
    ['flash', 'ocr'],
  ]);
  expect(parsed.provenance?.ocrRetryPages).toBe('2');
  expect(parsed.evidence).toEqual([]);
});

it('keeps the configured PDF tier when page routing is off', async () => {
  const { result, calls } = await run('off');
  expect((await result).provenance?.pdfPageRouting).toBeUndefined();
  expect(calls.map(({ tier, ocr_mode }) => [tier, ocr_mode])).toEqual([
    ['advanced', 'auto'],
  ]);
});

it('keeps the OCR draft when Standard fails and cancels the failed supplemental task', async () => {
  const { result, fetcher } = await run('standard', 'transport');
  const parsed = await result;
  expect(parsed.markdown).toContain('Recovered original fact');
  expect(parsed.quality?.issues).toContainEqual(
    expect.objectContaining({ code: 'PDF_STANDARD_UNAVAILABLE' }),
  );
  expect(
    fetcher.mock.calls.some(([url]) => url.pathname.endsWith('/2/cancel')),
  ).toBe(true);
});

it('keeps the baseline when a supplemental archive rebases its page number', async () => {
  const { result, calls } = await run('ocr', 'rebase');
  const parsed = await result;
  expect(calls).toHaveLength(2);
  expect(parsed.markdown).not.toContain('Recovered original fact');
  expect(parsed.quality?.issues).toContainEqual(
    expect.objectContaining({ code: 'PDF_PAGE_OCR_UNAVAILABLE' }),
  );
});

it('leaves a page with a native text layer for review when Flash misses its body', async () => {
  const { result, calls } = await run(
    'ocr',
    undefined,
    pdf([[], ['Native text']]),
  );
  const parsed = await result;
  expect(calls).toHaveLength(1);
  expect(parsed.ready).toBe(false);
  expect(parsed.quality?.issues).toContainEqual(
    expect.objectContaining({ code: 'NO_PAGE_TEXT', page: 2 }),
  );
});

it('discards uploaded assets when Standard ZIP storage fails', async () => {
  const { result, uploader } = await run('standard', 'storage');
  await expect(result).rejects.toThrow('storage down');
  expect(uploader.discard).toHaveBeenCalledExactlyOnceWith('test', [
    expect.objectContaining({ objectKey: 'mineru-structure.json' }),
  ]);
});

it.each(['standard-image', 'standard-rebase'] as const)(
  'keeps the OCR draft without publishing an unusable Standard candidate (%s)',
  async (failure) => {
    const { result, saved, calls } = await run('standard', failure);
    const parsed = await result;
    expect(calls).toHaveLength(3);
    expect(parsed.markdown).toContain('Recovered original fact');
    expect(parsed.quality?.status).toBe('needs_review');
    expect(parsed.quality?.issues).toContainEqual(
      expect.objectContaining({
        code: 'PDF_STANDARD_UNAVAILABLE',
        page: 2,
      }),
    );
    expect(parsed.evidence).toEqual([]);
    expect(saved).toEqual(['mineru-structure.json']);
  },
);

it('requires review when a full archive omits trailing pages of the original PDF', async () => {
  const captures = Promise.all([
    archive('flash', 'txt', originalPages.slice(0, 1), true, []),
  ]);
  const { result, calls } = await run(
    'standard',
    undefined,
    bytes,
    captures,
  );
  const parsed = await result;
  expect(calls).toHaveLength(1);
  expect(parsed.markdown).toContain('Existing baseline value');
  expect(parsed.ready).toBe(false);
  expect(parsed.quality?.issues).toContainEqual(
    expect.objectContaining({ code: 'PDF_PAGE_COUNT_MISMATCH', page: 2 }),
  );
});

it('preserves the draft for review if the original page count cannot be verified', async () => {
  const { result, calls } = await run(
    'standard',
    undefined,
    Buffer.from('invalid PDF'),
  );
  const parsed = await result;
  expect(calls).toHaveLength(1);
  expect(parsed.ready).toBe(false);
  expect(parsed.quality?.issues).toContainEqual(
    expect.objectContaining({ code: 'PDF_PAGE_COUNT_UNVERIFIED' }),
  );
});

it('keeps successful pages when an OCR and Standard batch both contain an unreadable page', async () => {
  const thirdPageImage = 'images/page_2_image_0.png';
  const thirdPage = {
    page_idx: 2,
    blocks: [{ type: 'image', image_source: thirdPageImage }],
  };
  const recoveredPage = {
    page_idx: 1,
    blocks: [
      { type: 'text', content: 'Recovered original fact' },
      { type: 'table', content: 'Check table structure' },
    ],
  };
  const alternative = {
    page_idx: 1,
    blocks: [{ type: 'text', content: 'Standard alternative reading' }],
  };
  const captures = Promise.all([
    archive('flash', 'txt', [...originalPages, thirdPage], true, [
      image,
      thirdPageImage,
    ]),
    archive('flash', 'ocr', [recoveredPage, thirdPage], false, [
      thirdPageImage,
    ]),
    archive('standard', 'ocr', [alternative, thirdPage], false, [
      thirdPageImage,
    ]),
  ]);
  const { result, calls, saved } = await run(
    'standard',
    undefined,
    pdf([[], [], []]),
    captures,
  );
  const parsed = await result;
  expect(
    calls.map(({ tier, files }) => [tier, files[0].page_range]),
  ).toEqual([
    ['flash', undefined],
    ['flash', '2,3'],
    ['standard', '2,3'],
  ]);
  expect(parsed.provenance?.ocrRetryPages).toBe('2');
  expect(parsed.ready).toBe(false);
  expect(parsed.markdown).toContain('Recovered original fact');
  expect(parsed.markdown).not.toContain('Standard alternative reading');
  expect(saved).toContain('images-page_2_image_0.png');
  expect(
    parsed.evidence?.filter(({ kind }) => kind === 'pdf_parse_candidate'),
  ).toEqual([
    expect.objectContaining({
      source: { page: 2 },
      text: 'Standard alternative reading',
    }),
  ]);
  expect(parsed.quality?.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        code: 'PDF_PAGE_OCR_UNAVAILABLE',
        page: 3,
      }),
      expect.objectContaining({
        code: 'PDF_STANDARD_UNAVAILABLE',
        page: 3,
      }),
    ]),
  );
});
