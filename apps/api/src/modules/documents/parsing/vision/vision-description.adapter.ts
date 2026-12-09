import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  parseVisionResponse,
  validateVisualDescription,
  VisualDescription,
} from './vision-response';
import { ImageAnalysisMode } from './image-analysis-policy';
import { VISUAL_DESCRIPTION_PROMPT } from './visual-description-prompt';
import {
  parsePdfRegionReview,
  PDF_REGION_REVIEW_PROMPT,
} from './pdf-region-review-response';
import { maxPdfReviewText, pdfReviewTargets } from './pdf-review-targets';
export {
  VisualDescription,
  validateVisualDescription,
} from './vision-response';
@Injectable()
export class VisionDescriptionAdapter {
  constructor(private readonly config: ConfigService) {
    if (
      !['ocr', 'auto', 'describe'].includes(
        config.get('IMAGE_ANALYSIS_MODE', 'ocr'),
      )
    )
      throw new Error('Invalid IMAGE_ANALYSIS_MODE');
  }
  get requested() {
    return this.mode !== 'ocr';
  }
  get mode(): ImageAnalysisMode {
    return this.config.get<ImageAnalysisMode>('IMAGE_ANALYSIS_MODE', 'ocr');
  }
  get configured(): boolean {
    if (this.legacyBase)
      return Boolean(
        this.config.get<string>('VISION_MODEL', '').trim() && this.revision,
      );
    return Boolean(
      this.config.get<string>('LITELLM_BASE_URL', '').trim() &&
      this.config.get<string>('LITELLM_API_KEY', '').trim() &&
      this.config.get<string>('VISION_MODEL', '').trim() &&
      this.revision,
    );
  }
  private get legacyBase() {
    return this.mode === 'describe'
      ? this.config.get<string>('VISION_BASE_URL', '').trim()
      : '';
  }
  get revision() {
    return this.config.get<string>('VISION_MODEL_REVISION', '').trim();
  }
  async describe(
    bytes: Buffer,
    mime: string,
    signal?: AbortSignal,
  ): Promise<VisualDescription> {
    const { payload, model, legacy } = await this.request(
      bytes,
      mime,
      VISUAL_DESCRIPTION_PROMPT,
      signal,
    );
    if (!legacy) return parseVisionResponse(payload, model);
    const content = (
      payload as { choices?: { message?: { content?: unknown } }[] }
    )?.choices?.[0]?.message?.content;
    if (typeof content !== 'string')
      throw new Error('Invalid visual description');
    const description: VisualDescription = JSON.parse(content);
    validateVisualDescription(description);
    const { facts, relations, uncertain } = description;
    return {
      description: description.description,
      facts,
      relations: relations.map(({ from, to, relation }) => ({
        from,
        to,
        relation,
      })),
      uncertain,
    };
  }
  async reviewPdfRegion(
    bytes: Buffer,
    mime: string,
    ocr: string,
    signal?: AbortSignal,
  ) {
    if (ocr.length > maxPdfReviewText)
      throw new Error('PDF OCR exceeds review budget');
    const targets = pdfReviewTargets(ocr);
    if (!targets.length) throw new Error('No PDF OCR targets to review');
    const { payload, model } = await this.request(
      bytes,
      mime,
      PDF_REGION_REVIEW_PROMPT,
      signal,
      { ocr, targets },
    );
    return parsePdfRegionReview(payload, model, targets);
  }
  private async request(
    bytes: Buffer,
    mime: string,
    prompt: string,
    signal?: AbortSignal,
    comparison?: {
      ocr: string;
      targets: ReturnType<typeof pdfReviewTargets>;
    },
  ) {
    const legacy = !comparison && this.legacyBase;
    const base = (legacy || this.config.get<string>('LITELLM_BASE_URL', ''))
      .trim()
      .replace(/\/$/, '');
    const model = this.config.get<string>('VISION_MODEL', '').trim();
    if (!base || !model || !this.revision)
      throw new Error(
        'A configured vision model with fixed revision is required',
      );
    if (bytes.length > 4 * 1024 * 1024)
      throw new Error('Vision image exceeds byte budget');
    const endpoint = new URL(`${base}/chat/completions`);
    if (
      !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password
    )
      throw new Error('Invalid vision endpoint');
    const key = this.config
      .get<string>(legacy ? 'VISION_API_KEY' : 'LITELLM_API_KEY', '')
      .trim();
    if (!legacy && !key)
      throw new Error('A LiteLLM gateway key is required');
    if (
      !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(
        mime,
      ) ||
      !bytes.length
    )
      throw new Error('Invalid vision image input');
    signal?.throwIfAborted();
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([
        AbortSignal.timeout(60000),
        ...(signal ? [signal] : []),
      ]),
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({
        model,
        stream: false,
        ...(model === 'deepseek-flash'
          ? { thinking: { type: 'disabled' } }
          : {}),
        temperature: 0,
        max_tokens: 1600,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: prompt,
          },
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: {
                  url: `data:${mime};base64,${bytes.toString('base64')}`,
                },
              },
              ...(comparison === undefined
                ? []
                : [{ type: 'text', text: JSON.stringify(comparison) }]),
            ],
          },
        ],
      }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('Vision provider unavailable');
    }
    const parts: Uint8Array[] = [];
    let total = 0;
    try {
      for await (const part of response.body) {
        total += part.length;
        if (total > 1024 * 1024)
          throw new Error('Vision output exceeds byte budget');
        parts.push(part);
      }
    } catch (error) {
      await response.body.cancel().catch(() => undefined);
      throw error;
    }
    const payload: unknown = JSON.parse(
      Buffer.concat(parts).toString('utf8'),
    );
    return { payload, model, legacy: Boolean(legacy) };
  }
}
