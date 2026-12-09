import { createHash } from 'node:crypto';
import { ParsedDocument } from '../file-parser.types';
import { VisionDescriptionAdapter } from './vision-description.adapter';

import {
  maxPdfReviewCalls,
  pdfReviewCandidates,
  pdfReviewInput,
} from './pdf-review-candidates';

export async function reviewPdfRegions(
  result: ParsedDocument,
  inputs: Map<string, { bytes: Buffer; mime: string }>,
  vision: VisionDescriptionAdapter,
  signal?: AbortSignal,
) {
  const images = (result.evidence ?? []).filter(
    (unit) => unit.kind === 'image' && unit.producer === 'mineru-v4',
  );
  const candidates = pdfReviewCandidates(images, inputs);
  if (!candidates.length) return;
  const issues = [...(result.quality?.issues ?? [])];
  const initialIssues = issues.length;
  let attempts = 0;
  let stopped = false;
  for (const image of candidates) {
    signal?.throwIfAborted();
    const id = 'pdf-visual-review-' + image.id;
    const source = image.source;
    const required = image.data.pdfOcrReview !== 'sample';
    const input = pdfReviewInput(image, inputs);
    if (
      !vision.configured ||
      stopped ||
      attempts >= maxPdfReviewCalls ||
      !input
    ) {
      image.data.pdfVisualReview = 'unavailable';
      if (required)
        issues.push({
          code: 'PDF_VISUAL_REVIEW_UNAVAILABLE',
          page: source.page,
          evidenceId: image.id,
          message: '该区域未取得视觉复核结果，请对照原图核对 OCR。',
        });
      continue;
    }
    try {
      attempts++;
      const review = await vision.reviewPdfRegion(
        input.bytes,
        input.mime,
        image.text,
        signal,
      );
      signal?.throwIfAborted();
      const conflicts = review.checks.filter(
        (field) => field.status === 'conflict',
      );
      const unresolved = review.checks.filter((field) => field.visual === null);
      const conflict = conflicts.length > 0;
      const needsReview =
        required ||
        conflict ||
        unresolved.length > 0 ||
        review.missing.length > 0;
      image.data.pdfVisualReview = needsReview ? 'needs_review' : 'checked';
      result.evidence!.push({
        schema: 'evidence-v1',
        id,
        kind: 'image',
        source,
        objectKeys: image.objectKeys,
        text: [
          needsReview ? 'PDF 视觉复核候选' : 'PDF 视觉抽查项目均一致',
          ...conflicts.map(
            ({ line, column, ocr, visual }) =>
              `第 ${line} 行${column ? `第 ${column} 列` : ''} · OCR ${ocr} · 视觉 ${visual}`,
          ),
          ...unresolved.map(
            ({ line, column, ocr }) =>
              `待核对 · 第 ${line} 行${column ? `第 ${column} 列` : ''} · OCR ${ocr}`,
          ),
          ...review.missing.map(
            ({ location, visual }) => `可能漏识别 · ${location} · ${visual}`,
          ),
        ].join('\n'),
        producer: 'vision:' + vision.revision,
        data: {
          representation: 'pdf_visual_review',
          review: needsReview ? 'needs_review' : 'checked',
          protocol: 'pdf-region-review-v2',
          inputEvidenceId: image.id,
          inputSha256: createHash('sha256').update(input.bytes).digest('hex'),
          modelRevision: vision.revision,
          ...review,
        },
      });
      if (needsReview)
        issues.push({
          code: conflict
            ? 'PDF_OCR_VISUAL_CONFLICT'
            : 'PDF_VISUAL_REVIEW_REQUIRED',
          page: source.page,
          evidenceId: id,
          message: conflict
            ? 'OCR 与视觉模型的读数有差异，请在解析证据中对照原图核对。'
            : '请对照原图核对视觉复核结果。',
        });
    } catch {
      signal?.throwIfAborted();
      stopped = true;
      image.data.pdfVisualReview = 'failed';
      if (required)
        issues.push({
          code: 'PDF_VISUAL_REVIEW_UNAVAILABLE',
          page: source.page,
          evidenceId: image.id,
          message: '视觉复核未返回有效结果，请对照原图核对 OCR。',
        });
    }
  }
  if (issues.length === initialIssues) return;
  result.ready = false;
  result.quality = {
    status: result.quality?.status === 'failed' ? 'failed' : 'needs_review',
    issues,
  };
  result.warnings = [
    ...new Set([...result.warnings, ...issues.map((issue) => issue.message)]),
  ];
}
