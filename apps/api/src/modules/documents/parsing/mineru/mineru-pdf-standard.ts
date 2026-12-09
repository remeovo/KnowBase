import {
  FileParserContext,
  ParsedDocument,
  ParseQuality,
} from '../file-parser.types';
import { mineruArchive } from './mineru-archive';
import { mineruResult } from './mineru-result';
import { verifyPdfPageRange } from './mineru-pdf-pages';
import { previewContext, RequestPages } from './mineru-pdf-preview';

export async function addStandardPdfCandidates(
  result: ParsedDocument,
  fileName: string,
  context: FileParserContext,
  allPages: number[],
  confirmedScanPages: number[],
  request: RequestPages,
  issues: ParseQuality['issues'],
  maxPages: number,
  maxBytes: number,
) {
  const target = new Set(
    result.quality?.issues.flatMap(({ code, page }) =>
      page &&
      (code.startsWith('PDF_TABLE_') ||
        code === 'PDF_OCR_FORM_REVIEW' ||
        (code === 'NO_PAGE_TEXT' && confirmedScanPages.includes(page)))
        ? [page]
        : [],
    ),
  );
  const pages = allPages.filter((page) => target.has(page));
  const ocr = pages.filter(
    (page) =>
      result.provenance?.mode === 'ocr' ||
      confirmedScanPages.includes(page),
  );
  const groups = { txt: pages.filter((page) => !ocr.includes(page)), ocr };
  for (const mode of ['txt', 'ocr'] as const) {
    const selected = groups[mode];
    if (!selected.length) continue;
    let pageText: Map<number, string>;
    let archive: Buffer | undefined;
    try {
      archive = await request(selected, mode, 'standard');
      const files = await mineruArchive(archive, maxBytes);
      verifyPdfPageRange(
        files,
        selected,
        'standard',
        mode,
        allPages.length,
      );
      const candidate = await mineruResult(
        files,
        fileName,
        previewContext,
        maxPages,
      );
      pageText = readableStandardPages(candidate);
    } catch {
      context.execution?.signal?.throwIfAborted();
      pageText = new Map();
    }
    for (const page of selected) {
      if (!pageText.has(page))
        issues.push({
          code: 'PDF_STANDARD_UNAVAILABLE',
          page,
          message:
            'Standard 未返回有效的局部解析，请对照原件核对当前草稿。',
        });
    }
    if (!archive || !pageText.size) continue;
    const asset = await context.uploadAsset({
      fileName: `mineru-standard-${mode}.zip`,
      type: 'attachment',
      data: archive,
      contentType: 'application/zip',
    });
    result.assets.push(asset);
    for (const [page, text] of pageText) {
      const id = `pdf-standard-${page}`;
      (result.evidence ??= []).push({
        schema: 'evidence-v1',
        id,
        kind: 'pdf_parse_candidate',
        source: { page },
        objectKeys: [asset.objectKey],
        text: text.slice(0, 20000),
        producer: 'mineru-standard',
        data: {
          review: 'needs_review',
          mode,
          truncated: text.length > 20000,
          mediaType: 'application/zip',
        },
      });
      issues.push({
        code: 'PDF_STANDARD_CANDIDATE',
        page,
        evidenceId: id,
        message: '已生成 Standard 候选，请在解析证据中对照原件核对。',
      });
    }
  }
}

/** An image or footer alone cannot supply a text alternative for the draft. */
function readableStandardPages(candidate: ParsedDocument) {
  const missing = new Set(
    candidate.quality?.issues
      .filter(({ code }) => code === 'NO_PAGE_TEXT')
      .map(({ page }) => page),
  );
  const byPage = new Map<number, string[]>();
  for (const block of candidate.blocks ?? []) {
    const page = block.source?.page;
    if (!page || missing.has(page) || block.text.startsWith('![')) continue;
    const blocks = byPage.get(page) ?? [];
    blocks.push(block.text);
    byPage.set(page, blocks);
  }
  return new Map(
    [...byPage].map(([page, blocks]) => [page, blocks.join('\n\n')]),
  );
}
