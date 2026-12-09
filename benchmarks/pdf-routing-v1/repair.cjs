const { isDeepStrictEqual } = require("node:util");
const { verifyOutputPages } = require("./routes.cjs");

const pageNumber = ({ page_idx }) => page_idx + 1;

function pagesForOcr(whole, inventory) {
  if (whole.resolvedMode !== "txt" || !whole.fullDocument) return [];
  const empty = new Set(
    whole.quality.issues
      .filter(({ code }) => code === "NO_PAGE_TEXT")
      .map(({ page }) => page),
  );
  return inventory
    .filter(
      ({ page, text, maxRasterFraction }) =>
        empty.has(page) && !text.trim() && maxRasterFraction > 0,
    )
    .map(({ page }) => page);
}

function gainedText(retry, pages) {
  if (retry.resolvedMode !== "ocr") return false;
  return pages.every((page) =>
    retry.rawBlocks
      .find((item) => pageNumber(item) === page)
      ?.blocks.some(
        ({ type, content }) =>
          !["image", "header", "footer", "page_number"].includes(type) &&
          /[\p{L}\p{N}]/u.test(content ?? ""),
      ),
  );
}

function replacePages(wholeFiles, retryFiles, allPages, pages) {
  const selected = new Set(pages);
  verifyOutputPages(
    allPages.filter((page) => selected.has(page)),
    pages,
  );
  const merged = new Map(wholeFiles);
  for (const name of ["structured_content.json", "middle_json.json"]) {
    const whole = JSON.parse(wholeFiles.get(name));
    const retry = JSON.parse(retryFiles.get(name));
    verifyOutputPages(whole.pages.map(pageNumber), allPages);
    verifyOutputPages(retry.pages.map(pageNumber), pages);
    if (
      whole.is_full_document !== true ||
      retry.is_full_document !== (pages.length === allPages.length) ||
      whole.schema !== retry.schema ||
      whole.schema_version !== retry.schema_version ||
      !isDeepStrictEqual(whole.metadata, retry.metadata) ||
      whole.extensions?.mineru?.tier !== retry.extensions?.mineru?.tier ||
      whole.extensions?.mineru?.parse_mode !== "txt" ||
      retry.extensions?.mineru?.parse_mode !== "ocr"
    )
      throw new Error(`Incompatible OCR coverage or metadata: ${name}`);
    const retries = new Map(
      retry.pages.map((page) => [pageNumber(page), page]),
    );
    merged.set(
      name,
      Buffer.from(
        JSON.stringify({
          schema: whole.schema,
          schema_version: whole.schema_version,
          metadata: whole.metadata,
          is_full_document: true,
          extensions: {
            mineru: {
              tier: whole.extensions.mineru.tier,
              parse_mode: "auto-with-local-ocr",
              ocr_pages: pages,
            },
          },
          pages: whole.pages.map(
            (page) => retries.get(pageNumber(page)) ?? page,
          ),
        }),
      ),
    );
  }
  for (const name of wholeFiles.keys()) {
    if (name.startsWith("images/") && selected.has(assetPage(name, allPages)))
      merged.delete(name);
  }
  for (const [name, bytes] of retryFiles) {
    if (!name.startsWith("images/")) continue;
    assetPage(name, pages);
    if (merged.has(name)) throw new Error(`Duplicate image path: ${name}`);
    merged.set(name, bytes);
  }
  // Delivery text is rebuilt from blocks. Keep both original markdowns in the audit record.
  merged.set(
    "markdown.md",
    Buffer.concat([
      wholeFiles.get("markdown.md"),
      Buffer.from(`\n\n<!-- OCR retry pages: ${pages.join(",")} -->\n\n`),
      retryFiles.get("markdown.md"),
    ]),
  );
  return merged;
}

function assetPage(name, coveredPages) {
  const match = /^images\/page_(\d+)_/u.exec(name);
  const page = match ? Number(match[1]) + 1 : NaN;
  if (!coveredPages.includes(page))
    throw new Error(`Unverified image page: ${name}`);
  return page;
}

module.exports = { pagesForOcr, gainedText, replacePages };
