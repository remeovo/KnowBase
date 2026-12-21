import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EvidenceUnit } from '../../evidence/evidence.types';
import { MarkdownChunkerService } from '../../../pipeline/chunk/markdown-chunker.service';
import { ParsedDocument } from '../file-parser.types';
import { completeParsedDocument } from '../parsed-document.util';
import { ImageSemanticEnricher } from './image-semantic-enricher';
import { VisionDescriptionAdapter } from './vision-description.adapter';

const image = (
  id: string,
  text: string,
  representation?: string,
): EvidenceUnit => ({
  schema: 'evidence-v1',
  id,
  kind: 'image',
  objectKeys: [id],
  source: { page: 1, blockIndex: 1 },
  producer: 'mineru-v4',
  text,
  data: {
    blockType: 'image',
    ...(representation ? { representation } : {}),
  },
});
const parsed = (evidence: EvidenceUnit[]): ParsedDocument => ({
  markdown: '原始 OCR',
  assets: [],
  ready: true,
  parser: 'mineru',
  warnings: [],
  quality: { status: 'accepted', issues: [] },
  evidence,
});
const inputs = (...keys: string[]) =>
  new Map(
    keys.map((key) => [
      key,
      { bytes: Buffer.from(key), mime: 'image/png' },
    ]),
  );
const description = {
  description: '审核后发布',
  facts: ['金额为0'],
  relations: [],
  uncertain: ['检查金额'],
};
const configured = {
  IMAGE_ANALYSIS_MODE: 'auto',
  LITELLM_BASE_URL: 'http://vision/v1',
  LITELLM_API_KEY: 'fixture',
  VISION_MODEL: 'knowledge-vision',
  VISION_MODEL_REVISION: 'fixed',
};
afterEach(() => vi.unstubAllGlobals());

describe('automatic image enrichment', () => {
  it('falls back without requests when a vision model is not configured', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const adapter = new VisionDescriptionAdapter(
      new ConfigService({ IMAGE_ANALYSIS_MODE: 'auto' }),
    );
    const result = parsed([image('a', '')]);
    await new ImageSemanticEnricher(adapter).enrich(result, inputs('a'));
    expect(fetch).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ready: true,
      quality: { status: 'accepted' },
    });
    expect(result.evidence?.[0].data).toMatchObject({
      semanticAnalysis: 'ocr_fallback',
      semanticFallback: 'VISION_NOT_CONFIGURED',
    });
  });
  it('describes every extracted image and preserves independent reviewable evidence', async () => {
    const adapter = new VisionDescriptionAdapter(
      new ConfigService(configured),
    );
    const describe = vi
      .spyOn(adapter, 'describe')
      .mockResolvedValue(description);
    const result = parsed([
      image('plain', '单据：A\n金额：-260元'),
      image('graph', '流程图'),
    ]);
    await new ImageSemanticEnricher(adapter).enrich(
      result,
      inputs('plain', 'graph'),
    );
    expect(describe).toHaveBeenCalledTimes(2);
    expect(describe.mock.calls.map((call) => call[0])).toEqual([
      Buffer.from('plain'),
      Buffer.from('graph'),
    ]);
    expect(
      result.evidence
        ?.slice(0, 2)
        .map((unit) => unit.data.semanticAnalysis),
    ).toEqual(['described', 'described']);
    expect(result.evidence?.[0].text).toBe('单据：A\n金额：-260元');
    expect(result.evidence?.[3]).toMatchObject({
      objectKeys: ['graph'],
      source: { page: 1, blockIndex: 1 },
      data: {
        representation: 'visual_description',
        inputEvidenceId: 'graph',
        review: 'needs_review',
      },
    });
    expect(result.markdown).toContain('原始 OCR');
    expect(result.markdown).not.toContain('检查金额');
    expect(result.evidence?.[3]).toMatchObject({
      text: expect.stringContaining('待核对: 检查金额'),
      data: { uncertain: ['检查金额'] },
    });
    expect(
      completeParsedDocument(result).blocks?.some((block) =>
        block.text.includes('金额为0'),
      ),
    ).toBe(true);
    expect(result.quality?.status).toBe('needs_review');
    expect(result.ready).toBe(false);
  });
  it('keeps model uncertainty available to reviewers but out of searchable chunks', async () => {
    const adapter = new VisionDescriptionAdapter(
      new ConfigService(configured),
    );
    vi.spyOn(adapter, 'describe').mockResolvedValue({
      description: '控制面板',
      facts: ['生产发布已关闭'],
      relations: [{ from: '审核', to: '发布', relation: '审批通过后' }],
      uncertain: ['右下角读数可能为 97.6'],
    });
    const result = parsed([image('panel', '')]);
    await new ImageSemanticEnricher(adapter).enrich(
      result,
      inputs('panel'),
    );
    const chunks = await new MarkdownChunkerService(
      new ConfigService(),
    ).splitStructured(result.markdown, result.sections);
    const descriptionChunk = chunks.find(({ content }) =>
      content.includes('生产发布已关闭'),
    );
    expect(descriptionChunk?.embeddingText).toContain('审核 → 发布');
    expect(
      chunks.every(
        ({ content, embeddingText }) =>
          !content.includes('97.6') && !embeddingText.includes('97.6'),
      ),
    ).toBe(true);
    const [original, visual] = result.evidence!;
    expect(visual.text).toContain('97.6');
    expect(visual.data.inputEvidenceId).toBe(original.id);
    expect(descriptionChunk?.ranges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: original.source }),
      ]),
    );
    expect(result.ready).toBe(false);
  });
  it('retains the primary quality status and stops visual sends after a provider error', async () => {
    const adapter = new VisionDescriptionAdapter(
      new ConfigService(configured),
    );
    const describe = vi
      .spyOn(adapter, 'describe')
      .mockRejectedValue(Error('supplier unavailable'));
    const result = parsed([image('a', ''), image('b', '流程图')]);
    const original = result.markdown;
    await new ImageSemanticEnricher(adapter).enrich(
      result,
      inputs('a', 'b'),
    );
    expect(describe).toHaveBeenCalledTimes(1);
    expect(result.markdown).toBe(original);
    expect(result.quality?.status).toBe('accepted');
    expect(result.ready).toBe(true);
    expect(
      result.evidence?.map((unit) => unit.data.semanticAnalysis),
    ).toEqual(['ocr_fallback', 'ocr_fallback']);
    expect(result.warnings.length).toBeGreaterThan(0);

    const draft = parsed([image('a', '')]);
    draft.ready = false;
    draft.quality = {
      status: 'needs_review',
      issues: [{ code: 'NO_PAGE_TEXT', message: 'review OCR' }],
    };
    await new ImageSemanticEnricher(adapter).enrich(draft, inputs('a'));
    expect(draft.ready).toBe(false);
    expect(draft.quality.issues[0].code).toBe('NO_PAGE_TEXT');
  });
  it('uses the original upload once even if MinerU also emits crop assets', async () => {
    const adapter = new VisionDescriptionAdapter(
      new ConfigService(configured),
    );
    const describe = vi
      .spyOn(adapter, 'describe')
      .mockResolvedValue(description);
    const result = parsed([
      image('crop', ''),
      image(
        'original',
        '模式一：全量\n模式二：灰度\n生效日期：12月6日',
        'original_image',
      ),
    ]);
    await new ImageSemanticEnricher(adapter).enrich(
      result,
      inputs('crop', 'original'),
    );
    expect(describe).toHaveBeenCalledTimes(1);
    expect(describe.mock.calls[0][0]).toEqual(Buffer.from('original'));
    expect(result.evidence?.at(-1)?.objectKeys).toEqual(['original']);
  });
  it('skips unsupported input without stopping valid candidates and respects explicit OCR mode', async () => {
    const adapter = new VisionDescriptionAdapter(
      new ConfigService(configured),
    );
    const describe = vi
      .spyOn(adapter, 'describe')
      .mockResolvedValue(description);
    const result = parsed([image('large', ''), image('graph', '')]);
    const files = inputs('graph');
    files.set('large', {
      bytes: Buffer.alloc(4 * 1024 * 1024 + 1),
      mime: 'image/png',
    });
    await new ImageSemanticEnricher(adapter).enrich(result, files);
    expect(describe).toHaveBeenCalledTimes(1);
    expect(result.evidence?.[0].data.semanticFallback).toBe(
      'IMAGE_DESCRIPTION_UNSUPPORTED',
    );
    const off = new VisionDescriptionAdapter(
      new ConfigService({ ...configured, IMAGE_ANALYSIS_MODE: 'ocr' }),
    );
    const offDescribe = vi.spyOn(off, 'describe');
    await new ImageSemanticEnricher(off).enrich(
      parsed([image('graph', '')]),
      inputs('graph'),
    );
    expect(offDescribe).not.toHaveBeenCalled();
  });
  it('propagates cancellation and validates the mode', async () => {
    const adapter = new VisionDescriptionAdapter(
      new ConfigService(configured),
    );
    const controller = new AbortController();
    vi.spyOn(adapter, 'describe').mockImplementation(async () => {
      controller.abort();
      throw Error('cancelled');
    });
    await expect(
      new ImageSemanticEnricher(adapter).enrich(
        parsed([image('graph', '')]),
        inputs('graph'),
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(
      () =>
        new VisionDescriptionAdapter(
          new ConfigService({ IMAGE_ANALYSIS_MODE: 'invalid' }),
        ),
    ).toThrow('Invalid IMAGE_ANALYSIS_MODE');
  });
});
