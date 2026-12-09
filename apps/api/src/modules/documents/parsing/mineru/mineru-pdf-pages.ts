import { isDeepStrictEqual } from 'node:util';
import type pdfParse from 'pdf-parse';

interface PdfBlock {
  type: string;
  content?: string;
  image_source?: string;
}
interface PdfPage {
  page_idx: number;
  blocks: PdfBlock[];
}

type Archive = Map<string, Buffer>;
const json = (files: Archive, name: string) =>
  JSON.parse(files.get(name)!.toString('utf8'));
const pageNumbers = (pages: PdfPage[]) =>
  pages.map(({ page_idx }) => page_idx + 1);
export const pdfPages = (files: Archive): PdfPage[] =>
  json(files, 'structured_content.json').pages;

export async function inspectPdfPages(
  pdf: Buffer,
  pages: number[],
  signal: AbortSignal,
) {
  const checked = new Set<number>();
  const wanted = new Set(pages);
  // Load the CommonJS entry through require so it sees its parent module.
  const inspect: typeof pdfParse = require('pdf-parse');
  const inventory = await inspect(new Uint8Array(pdf) as Buffer, {
    max: Math.max(1, ...pages),
    pagerender: async (page: {
      pageNumber: number;
      getTextContent(): Promise<{ items: { str?: string }[] }>;
    }) => {
      signal.throwIfAborted();
      if (wanted.has(page.pageNumber)) {
        const { items } = await page.getTextContent();
        if (items.every(({ str }) => !str?.trim()))
          checked.add(page.pageNumber);
      }
      return '';
    },
  });
  signal.throwIfAborted();
  if (!Number.isSafeInteger(inventory.numpages) || inventory.numpages < 1)
    throw new Error('Unable to verify original PDF page count');
  return {
    count: inventory.numpages,
    empty: pages.filter((page) => checked.has(page)),
  };
}

function imagePage(path: string, allowed: number[]) {
  const match = /^images\/page_(\d+)_/u.exec(path);
  const page = match ? Number(match[1]) + 1 : NaN;
  if (!allowed.includes(page))
    throw new Error('Unverified MinerU image page');
  return page;
}

export function verifyPdfPageRange(
  files: Archive,
  pages: number[],
  tier: string,
  mode: string,
  total: number,
) {
  for (const name of ['structured_content.json', 'middle_json.json']) {
    const data = json(files, name);
    if (
      !isDeepStrictEqual(pageNumbers(data.pages), pages) ||
      data.is_full_document !== (pages.length === total) ||
      data.extensions?.mineru?.tier !== tier ||
      data.extensions?.mineru?.parse_mode !== mode
    )
      throw new Error('Incompatible MinerU page range');
  }
  for (const path of files.keys())
    if (path.startsWith('images/')) imagePage(path, pages);
}

export function mergePdfOcrPages(
  whole: Archive,
  retry: Archive,
  pages: number[],
) {
  const merged = new Map(whole);
  const allPages = pageNumbers(pdfPages(whole));
  verifyPdfPageRange(whole, allPages, 'flash', 'txt', allPages.length);
  verifyPdfPageRange(retry, pages, 'flash', 'ocr', allPages.length);
  const recovered = pdfPages(retry).filter(({ blocks }) =>
    blocks.some(
      ({ type, content }) =>
        !['image', 'header', 'footer', 'page_number'].includes(type) &&
        /[\p{L}\p{N}]/u.test(content ?? ''),
    ),
  );
  if (!recovered.length) return { files: whole, applied: [] };
  const applied = pageNumbers(recovered);
  const selected = new Set(applied);
  for (const name of ['structured_content.json', 'middle_json.json']) {
    const base = json(whole, name);
    const supplement = json(retry, name);
    if (
      !isDeepStrictEqual(base.metadata, supplement.metadata) ||
      base.schema !== supplement.schema ||
      base.schema_version !== supplement.schema_version
    )
      throw new Error('Incompatible MinerU OCR metadata');
    const replacements = new Map(
      (supplement.pages as PdfPage[]).map((page) => [page.page_idx, page]),
    );
    base.pages = (base.pages as PdfPage[]).map((page) =>
      selected.has(page.page_idx + 1)
        ? replacements.get(page.page_idx)
        : page,
    );
    Object.assign(base.extensions.mineru, {
      parse_mode: 'auto-with-local-ocr',
      ocr_pages: applied,
    });
    merged.set(name, Buffer.from(JSON.stringify(base)));
  }
  for (const path of whole.keys())
    if (
      path.startsWith('images/') &&
      selected.has(imagePage(path, allPages))
    )
      merged.delete(path);
  for (const [path, bytes] of retry)
    if (path.startsWith('images/') && selected.has(imagePage(path, pages)))
      merged.set(path, bytes);
  // The adapter rebuilds the readable draft from the merged structured pages.
  return { files: merged, applied };
}
