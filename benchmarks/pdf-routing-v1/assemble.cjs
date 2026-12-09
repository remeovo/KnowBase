const { isDeepStrictEqual } = require("node:util");
const { verifyOutputPages } = require("./routes.cjs");

function assemble(runs, pageCount) {
  const expected = Array.from({ length: pageCount }, (_, index) => index + 1);
  verifyOutputPages(
    runs.flatMap(({ pages }) => pages),
    expected,
  );

  const assembled = new Map();
  const encodings = [
    ["structured_content.json", undefined],
    ["middle_json.json", "docvortex.middle"],
  ];
  for (const [name, schema] of encodings) {
    const parts = runs.map(({ files, pages }) => {
      const part = JSON.parse(files.get(name).toString("utf8"));
      if (
        part.schema !== schema ||
        !Array.isArray(part.pages) ||
        part.metadata?.file_suffix !== "pdf" ||
        part.metadata?.document?.page_count !== pageCount
      )
        throw new Error(`Invalid PDF page result: ${name}`);
      verifyOutputPages(
        part.pages.map(({ page_idx }) => page_idx + 1),
        pages,
      );
      return part;
    });
    const [first] = parts;
    if (
      parts.some(
        (part) =>
          part.schema_version !== first.schema_version ||
          !isDeepStrictEqual(part.metadata, first.metadata) ||
          part.extensions?.mineru?.tier !== first.extensions?.mineru?.tier,
      )
    )
      throw new Error(
        `PDF page results disagree on engine or document metadata: ${name}`,
      );

    // Segment and layout extensions can describe only a subset of pages.
    const merged = {
      schema,
      schema_version: first.schema_version,
      metadata: first.metadata,
      is_full_document: true,
      pages: parts.flatMap((part) => part.pages),
      extensions: {
        mineru: {
          tier: first.extensions?.mineru?.tier,
          parse_mode: "page-routed",
        },
      },
    };
    assembled.set(name, Buffer.from(JSON.stringify(merged)));
  }
  for (const { files } of runs) {
    for (const [name, bytes] of files) {
      if (!name.startsWith("images/")) continue;
      if (assembled.has(name)) throw new Error(`Duplicate image path: ${name}`);
      assembled.set(name, bytes);
    }
  }
  // Keep segment markdown as an audit asset. The adapter builds delivery content from blocks.
  assembled.set(
    "markdown.md",
    Buffer.concat(
      runs.flatMap(({ files }) => [
        files.get("markdown.md"),
        Buffer.from("\n\n"),
      ]),
    ),
  );
  return assembled;
}

module.exports = { assemble };
