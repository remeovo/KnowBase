import { FileParserContext, ParseQuality } from '../file-parser.types';
import { mineruArchive } from './mineru-archive';
import { mineruResult } from './mineru-result';
import {
  inspectPdfPages,
  mergePdfOcrPages,
  pdfPages,
} from './mineru-pdf-pages';
import { previewContext, RequestPages } from './mineru-pdf-preview';
import { addStandardPdfCandidates } from './mineru-pdf-standard';

/** Rebuilds the draft after OCR and keeps Standard evidence separate from the draft text. */
export class MineruPdfRouting {
  constructor(
    private readonly maxPages: number,
    private readonly maxBytes: number,
  ) {}

  async parse(
    baseline: Map<string, Buffer>,
    buffer: Buffer,
    fileName: string,
    context: FileParserContext,
    routing: 'ocr' | 'standard',
    signal: AbortSignal,
    request: RequestPages,
  ) {
    const original = await mineruResult(
      baseline,
      fileName,
      previewContext,
      this.maxPages,
    );
    const pageData = pdfPages(baseline);
    const total = pageData.length;
    const issues: ParseQuality['issues'] = [];
    if (
      original.provenance?.tier !== 'flash' ||
      original.quality?.issues.some(({ code }) =>
        ['PARTIAL_DOCUMENT', 'MISSING_PAGE'].includes(code),
      )
    )
      return mineruResult(baseline, fileName, context, this.maxPages);

    let files = baseline;
    let applied: number[] = [];
    const missing = new Set(
      original.quality?.issues
        .filter(({ code }) => code === 'NO_PAGE_TEXT')
        .map(({ page }) => page),
    );
    const scanPages = pageData
      .filter(({ blocks }) =>
        blocks.some(
          ({ type, image_source }) =>
            type === 'image' && image_source && baseline.has(image_source),
        ),
      )
      .map(({ page_idx }) => page_idx + 1);
    const possible =
      original.provenance.mode === 'txt'
        ? scanPages.filter((page) => missing.has(page))
        : [];
    // A contiguous archive that claims to be full can still omit trailing pages.
    const inventory = await inspectPdfPages(buffer, possible, signal).catch(
      () => {
        context.execution?.signal?.throwIfAborted();
        return undefined;
      },
    );
    const verified = inventory?.count === total;
    if (!inventory) {
      issues.push({
        code: 'PDF_PAGE_COUNT_UNVERIFIED',
        message: '无法核验原件页数，请核对 PDF 和解析草稿。',
      });
    } else if (!verified) {
      issues.push({
        code: 'PDF_PAGE_COUNT_MISMATCH',
        ...(inventory.count > total ? { page: total + 1 } : {}),
        message: `原件有 ${inventory.count} 页，整份解析返回 ${total} 页，请核对原件。`,
      });
    }
    const empty = inventory?.count === total ? inventory.empty : [];
    if (empty.length) {
      try {
        const retry = await mineruArchive(
          await request(empty, 'ocr', 'flash'),
          this.maxBytes,
        );
        const merged = mergePdfOcrPages(baseline, retry, empty);
        // Validate the full draft before any durable write or fallback.
        if (merged.applied.length)
          await mineruResult(
            merged.files,
            fileName,
            previewContext,
            this.maxPages,
          );
        ({ files, applied } = merged);
      } catch {
        context.execution?.signal?.throwIfAborted();
      }
      for (const page of empty) {
        if (!applied.includes(page))
          issues.push({
            code: 'PDF_PAGE_OCR_UNAVAILABLE',
            page,
            message: '缺页 OCR 补跑未取得有效结果，请核对原件。',
          });
      }
    }
    const result = await mineruResult(
      files,
      fileName,
      context,
      this.maxPages,
    );
    result.parseStrategy += `:pdf-page-routing-v1:${routing}`;
    result.provenance!.pdfPageRouting = routing;
    if (applied.length)
      result.provenance!.ocrRetryPages = applied.join(',');
    if (verified && routing === 'standard') {
      await addStandardPdfCandidates(
        result,
        fileName,
        context,
        pageData.map(({ page_idx }) => page_idx + 1),
        original.provenance.mode === 'ocr' ? scanPages : empty,
        request,
        issues,
        this.maxPages,
        this.maxBytes,
      );
    }
    if (issues.length) {
      result.ready = false;
      result.quality = {
        status: 'needs_review',
        issues: [...(result.quality?.issues ?? []), ...issues],
      };
      result.warnings.push(...issues.map(({ message }) => message));
      result.error = 'Parsed content requires manual review.';
    }
    return result;
  }
}
