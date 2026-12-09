import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ParsedDocument } from '../file-parser.types';
import { EvidenceUnit } from '../../evidence/evidence.types';
import { imageAnalysisReason } from './image-analysis-policy';
import { appendVisualEvidence } from './append-visual-evidence';
import { reviewPdfRegions } from './review-pdf-regions';
import {
  VisionDescriptionAdapter,
  VisualDescription,
} from './vision-description.adapter';
@Injectable()
export class ImageSemanticEnricher {
  constructor(private readonly vision: VisionDescriptionAdapter) {}
  async enrich(
    result: ParsedDocument,
    inputs: Map<string, { bytes: Buffer; mime: string }>,
    signal?: AbortSignal,
    extension?: string,
  ) {
    if (!this.vision.requested) return;
    if (extension === '.pdf') {
      const { tier, pdfPageRouting } = result.provenance ?? {};
      // MinerU's hybrid parser already extracts PDF regions with its own VLM.
      if (
        this.vision.mode === 'auto' &&
        result.parser === 'mineru' &&
        (tier === 'standard' ||
          tier === 'advanced' ||
          pdfPageRouting === 'standard')
      )
        return;
      await reviewPdfRegions(result, inputs, this.vision, signal);
      return;
    }
    const images = (result.evidence ?? []).filter(
      (unit) =>
        unit.kind === 'image' &&
        unit.data.representation !== 'visual_description',
    );
    if (!images.length) return;
    const automatic = this.vision.mode === 'auto';
    // A standalone upload already has a full-resolution original; avoid
    // paying for its parser-generated crops as separate visual descriptions.
    const original =
      automatic &&
      images.find(
        (image) => image.data.representation === 'original_image',
      );
    const candidates = original ? [original] : images;
    let attempted = 0;
    let providerStopped = false;
    // Only reuse within this document attempt; each source keeps its own evidence and permissions.
    const descriptions = new Map<string, Promise<VisualDescription>>();
    const issues = [...(result.quality?.issues ?? [])];
    const originalIssueCount = issues.length;
    const warnings: string[] = [];
    const fallback = (
      image: EvidenceUnit,
      code: string,
      message: string,
    ) => {
      if (automatic) {
        image.data.semanticAnalysis = 'ocr_fallback';
        image.data.semanticFallback = code;
        warnings.push(message);
        return;
      }
      issues.push({ code, evidenceId: image.id, message });
    };
    for (const image of candidates) {
      signal?.throwIfAborted();
      if (automatic) {
        image.data.semanticRoutingReason = imageAnalysisReason(image);
        if (!this.vision.configured) {
          fallback(
            image,
            'VISION_NOT_CONFIGURED',
            'Vision route unavailable; OCR and original image retained.',
          );
          continue;
        }
      }
      const id = `description-${image.id}`;
      if (providerStopped) {
        fallback(
          image,
          'IMAGE_DESCRIPTION_FAILED',
          'Visual batch stopped after a provider failure; original image remains available.',
        );
        continue;
      }
      const input = inputs.get(image.objectKeys[0]);
      if (!input) {
        fallback(
          image,
          'IMAGE_DESCRIPTION_MISSING',
          'Visual description requires review: image missing or image count budget exceeded.',
        );
        continue;
      }
      if (
        automatic &&
        (input.bytes.length === 0 ||
          input.bytes.length > 4 * 1024 * 1024 ||
          !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(
            input.mime,
          ))
      ) {
        fallback(
          image,
          'IMAGE_DESCRIPTION_UNSUPPORTED',
          'Image exceeds visual input capabilities; OCR and original image retained.',
        );
        continue;
      }
      const inputSha256 = createHash('sha256')
        .update(input.bytes)
        .digest('hex');
      const key = `${input.mime}:${inputSha256}`;
      if (!descriptions.has(key) && attempted >= 12) {
        fallback(
          image,
          'IMAGE_DESCRIPTION_MISSING',
          'Visual description unique-image budget exceeded; original image remains available.',
        );
        continue;
      }
      try {
        if (!descriptions.has(key)) {
          attempted++;
          descriptions.set(
            key,
            this.vision.describe(input.bytes, input.mime, signal),
          );
        }
        const description = await descriptions.get(key)!;
        if (automatic) image.data.semanticAnalysis = 'described';
        appendVisualEvidence(
          result,
          image,
          description,
          this.vision.revision,
          inputSha256,
        );
        issues.push({
          code: 'IMAGE_DESCRIPTION_REVIEW',
          evidenceId: id,
          message:
            'Generated image description must be checked against the image before adoption.',
        });
      } catch (error) {
        signal?.throwIfAborted();
        providerStopped = true;
        fallback(
          image,
          'IMAGE_DESCRIPTION_FAILED',
          'Visual description unavailable; OCR and original image remain available for review.',
        );
      }
    }
    if (issues.length > originalIssueCount) {
      result.ready = false;
      result.quality = {
        status:
          result.quality?.status === 'failed' ? 'failed' : 'needs_review',
        issues,
      };
    }
    result.warnings = [
      ...new Set([
        ...result.warnings,
        ...warnings,
        ...issues.map((issue) => issue.message),
      ]),
    ];
  }
}
