import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mineruResult } from '../mineru/mineru-result';
import { ImageSemanticEnricher } from './image-semantic-enricher';
import { pdfReviewTargets } from './pdf-review-targets';
import { VisionDescriptionAdapter } from './vision-description.adapter';

const region = 'images/page_0_table.png';
const photo = 'images/page_0_photo.png';
const ocr = '```\nTotal  -260 yuan\n```';
const settings = {
  IMAGE_ANALYSIS_MODE: 'auto',
  LITELLM_BASE_URL: 'http://gateway/v1',
  LITELLM_API_KEY: 'fixture',
  VISION_MODEL: 'knowledge-vision',
  VISION_MODEL_REVISION: 'fixed',
};

function parsed(
  mode = 'ocr',
  copies = 1,
  text?: string,
  ocrPages = [1],
  tier = 'flash',
) {
  const structure = {
    is_full_document: true,
    extensions: { mineru: { parse_mode: mode, ocr_pages: ocrPages, tier } },
    pages: [
      {
        page_idx: 0,
        blocks: [
          ...Array.from({ length: copies }, () => ({
            type: 'table',
            content: ocr,
            image_source: region,
            bbox: [0, 0.1, 0.8, 0.5],
          })),
          ...(text
            ? [{ type: 'table', content: text, image_source: photo }]
            : []),
          { type: 'image', image_source: photo },
        ],
      },
    ],
  };
  return mineruResult(
    new Map([
      ['structured_content.json', Buffer.from(JSON.stringify(structure))],
      [
        'middle_json.json',
        Buffer.from('{"schema":"docvortex.middle","schema_version":"2.0"}'),
      ],
      ['markdown.md', Buffer.from(ocr)],
      [region, Buffer.from('crop')],
      [photo, Buffer.from('photo')],
    ]),
    'sample.pdf',
    {
      documentId: 'doc',
      uploadAsset: async ({ type, fileName }) => ({
        type,
        objectKey: fileName,
        url: '/asset/' + fileName,
      }),
    },
    10,
  );
}

const inputs = new Map([
  [
    region.replace('/', '-'),
    { bytes: Buffer.from('crop'), mime: 'image/png' },
  ],
]);

function response(ocrInput: string, kind = 'match') {
  const checks = pdfReviewTargets(ocrInput).map(({ id, ocr }, index) => {
    if (index === 0) {
      if (kind === 'conflict')
        return { id, status: kind, visual: ocr.replace('-260', '-280') };
      if (kind === 'invalid')
        return { id, status: 'match', visual: 'fabricated reading' };
      if (kind === 'unreadable') return { id, status: kind, visual: null };
    }
    return { id, status: 'match', visual: ocr };
  });
  if (kind === 'omitted') checks.shift();
  return Response.json({
    model: 'provider-vision',
    choices: [
      {
        finish_reason: 'stop',
        message: {
          content: JSON.stringify({
            checks,
            missing:
              kind === 'missing'
                ? [{ location: 'row 3', visual: 'Fee' }]
                : [],
            observations: ['General recap'],
          }),
        },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
}

function responding(kind = 'match') {
  return vi.fn(async (_url: URL, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    return response(
      JSON.parse(request.messages[1].content[1].text).ocr,
      kind,
    );
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('targeted PDF vision review', () => {
  it.each([
    ['standard', 'auto', false],
    ['advanced', 'auto', false],
    ['basic', 'auto', true],
    ['standard', 'describe', true],
  ] as const)(
    'handles MinerU %s in %s mode without duplicate automatic review',
    async (tier, mode, callsModel) => {
      const fetcher = responding();
      vi.stubGlobal('fetch', fetcher);
      const result = await parsed('ocr', 1, undefined, [1], tier);
      const before = structuredClone(result);
      await new ImageSemanticEnricher(
        new VisionDescriptionAdapter(
          new ConfigService({ ...settings, IMAGE_ANALYSIS_MODE: mode }),
        ),
      ).enrich(result, inputs, undefined, '.pdf');
      expect(fetcher).toHaveBeenCalledTimes(callsModel ? 1 : 0);
      if (!callsModel) expect(result).toEqual(before);
    },
  );

  const cleanTable = '| Item | Total |\n| --- | --- |\n| Fee | -260 yuan |';
  const pictures = new Map(inputs).set(photo.replace('/', '-'), {
    bytes: Buffer.from('ordinary'),
    mime: 'image/png',
  });

  it.each([true, false])(
    'samples a valid OCR table and only opens human review if findings need it (%s)',
    async (difference) => {
      const fetcher = responding(difference ? 'conflict' : 'match');
      vi.stubGlobal('fetch', fetcher);
      const result = await parsed('ocr', 0, cleanTable);
      expect(result.ready).toBe(true);
      const markdown = result.markdown;
      await new ImageSemanticEnricher(
        new VisionDescriptionAdapter(new ConfigService(settings)),
      ).enrich(result, pictures, undefined, '.pdf');
      expect(fetcher).toHaveBeenCalledOnce();
      expect(result.ready).toBe(!difference);
      expect(result.quality?.issues.map(({ code }) => code)).toEqual(
        difference ? ['PDF_OCR_VISUAL_CONFLICT'] : [],
      );
      expect(result.evidence?.at(-1)?.data.review).toBe(
        difference ? 'needs_review' : 'checked',
      );
      expect(result.markdown).toBe(markdown);
    },
  );

  it.each(['omitted', 'unreadable', 'missing'])(
    'flags a normal region with %s field results for review',
    async (kind) => {
      vi.stubGlobal('fetch', responding(kind));
      const result = await parsed('ocr', 0, cleanTable);
      await new ImageSemanticEnricher(
        new VisionDescriptionAdapter(new ConfigService(settings)),
      ).enrich(result, pictures, undefined, '.pdf');
      expect(result.ready).toBe(false);
      expect(result.evidence?.at(-1)?.data.review).toBe('needs_review');
    },
  );

  it('checks only one ordinary region regardless of its input order', async () => {
    const fetcher = responding();
    vi.stubGlobal('fetch', fetcher);
    const result = await parsed('ocr', 0, cleanTable);
    const original = result.evidence![0];
    result.evidence!.push({
      ...original,
      id: 'other-region',
      data: { ...original.data },
    });
    const reverse = structuredClone(result);
    reverse.evidence!.reverse();
    const enricher = new ImageSemanticEnricher(
      new VisionDescriptionAdapter(new ConfigService(settings)),
    );
    await enricher.enrich(result, pictures, undefined, '.pdf');
    await enricher.enrich(reverse, pictures, undefined, '.pdf');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.evidence?.at(-1)?.data.inputEvidenceId).toBe(
      reverse.evidence?.at(-1)?.data.inputEvidenceId,
    );
    expect(
      result.evidence?.filter(
        (unit) => unit.data.pdfVisualReview === 'not_selected',
      ),
    ).toHaveLength(1);
  });

  it('reserves one of four calls for a normal region when structural flags fill the queue', async () => {
    const fetcher = responding();
    vi.stubGlobal('fetch', fetcher);
    const result = await parsed('ocr', 5, cleanTable);
    await new ImageSemanticEnricher(
      new VisionDescriptionAdapter(new ConfigService(settings)),
    ).enrich(result, pictures, undefined, '.pdf');
    expect(fetcher).toHaveBeenCalledTimes(4);
    const reviewed = result.evidence?.filter(
      (unit) => unit.data.representation === 'pdf_visual_review',
    );
    expect(reviewed?.map((unit) => unit.data.review)).toEqual([
      'needs_review',
      'needs_review',
      'needs_review',
      'checked',
    ]);
  });

  it('keeps native pages of a mixed PDF out of the OCR samples', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const result = await parsed('auto-with-local-ocr', 0, cleanTable, [2]);
    await new ImageSemanticEnricher(
      new VisionDescriptionAdapter(new ConfigService(settings)),
    ).enrich(result, pictures, undefined, '.pdf');
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.evidence?.every((unit) => !unit.data.pdfOcrReview)).toBe(
      true,
    );
  });

  it('sends only the suspect crop and retains both readings in review evidence', async () => {
    const fetcher = responding('conflict');
    vi.stubGlobal('fetch', fetcher);
    const result = await parsed('auto-with-local-ocr');
    const markdown = result.markdown;
    const sections = structuredClone(result.sections);
    const enricher = new ImageSemanticEnricher(
      new VisionDescriptionAdapter(new ConfigService(settings)),
    );
    await enricher.enrich(result, inputs, undefined, '.pdf');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(
      JSON.parse(String(fetcher.mock.calls[0][1].body)).messages[1].content,
    ).toEqual([
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,Y3JvcA==' },
      },
      {
        type: 'text',
        text: JSON.stringify({ ocr, targets: pdfReviewTargets(ocr) }),
      },
    ]);
    const [original, _, review] = result.evidence!;
    expect(original.text).toBe(ocr);
    expect(review.source).toEqual(original.source);
    expect(review.objectKeys).toEqual(original.objectKeys);
    expect(review.text).toContain(
      'OCR Total  -260 yuan · 视觉 Total  -280 yuan',
    );
    expect(review.data).toMatchObject({
      representation: 'pdf_visual_review',
      usage: { totalTokens: 15 },
    });
    expect(result.markdown).toBe(markdown);
    expect(result.sections).toEqual(sections);
    expect(result.ready).toBe(false);
    expect(result.quality?.issues).toContainEqual(
      expect.objectContaining({
        code: 'PDF_OCR_VISUAL_CONFLICT',
        page: 1,
        evidenceId: review.id,
      }),
    );
  });

  it.each([
    ['txt', settings, false],
    ['ocr', { ...settings, IMAGE_ANALYSIS_MODE: 'ocr' }, false],
    ['ocr', { ...settings, VISION_MODEL: '' }, true],
  ] as const)(
    'keeps the original when the route is inapplicable or unavailable',
    async (mode, config, unavailable) => {
      const fetcher = vi.fn();
      vi.stubGlobal('fetch', fetcher);
      const result = await parsed(mode);
      await new ImageSemanticEnricher(
        new VisionDescriptionAdapter(new ConfigService(config)),
      ).enrich(result, inputs, undefined, '.pdf');
      expect(fetcher).not.toHaveBeenCalled();
      expect(result.evidence).toHaveLength(2);
      expect(
        result.quality?.issues.some(
          (issue) => issue.code === 'PDF_VISUAL_REVIEW_UNAVAILABLE',
        ),
      ).toBe(unavailable);
    },
  );

  it('rejects an inconsistent reading and stops sending subsequent crops', async () => {
    const fetcher = responding('invalid');
    vi.stubGlobal('fetch', fetcher);
    const result = await parsed('ocr', 2);
    await new ImageSemanticEnricher(
      new VisionDescriptionAdapter(new ConfigService(settings)),
    ).enrich(result, inputs, undefined, '.pdf');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(result.evidence).toHaveLength(3);
    expect(
      result.quality?.issues.filter(
        (issue) => issue.code === 'PDF_VISUAL_REVIEW_UNAVAILABLE',
      ),
    ).toHaveLength(2);
  });
});
