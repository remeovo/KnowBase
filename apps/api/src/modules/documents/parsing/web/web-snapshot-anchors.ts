import { DomUtils, parseDocument } from 'htmlparser2';
import { markdownBlocks } from '../../../ingestion/markdown-blocks';
import type { ParsedDocument } from '../file-parser.types';

const textKey = (kind: string, text: string) =>
  JSON.stringify([kind, text.replace(/\s+/gu, ' ').trim()]);

function bodyAnchors(html: string) {
  const anchors = new Map<string, string | undefined>();
  type Node = ReturnType<typeof parseDocument>['children'][number];
  const visit = (nodes: Node[], enclosing?: string) => {
    const headings: Array<{ level: number; anchor?: string }> = [];
    for (const node of nodes) {
      if (!DomUtils.isTag(node)) continue;
      const id = node.attribs.id;
      const heading = /^h([1-6])$/.exec(node.name);
      if (heading) {
        const level = Number(heading[1]);
        while (headings.length && headings.at(-1)!.level >= level)
          headings.pop();
        headings.push({ level, anchor: id });
      }
      const anchor = id ?? headings.at(-1)?.anchor ?? enclosing;
      if (heading || node.name === 'p') {
        const key = textKey(
          heading ? 'heading' : 'paragraph',
          DomUtils.textContent(node),
        );
        anchors.set(key, anchors.has(key) ? undefined : anchor);
      } else {
        // A heading inside a nested container cannot label later siblings outside it.
        visit(node.children, anchor);
      }
    }
  };
  visit(parseDocument(html).children);
  return anchors;
}

/** Attach a verified original id without changing the captured text or parser offsets. */
export function restoreWebSnapshotAnchors(
  result: ParsedDocument,
  body: string,
) {
  const anchors = bodyAnchors(body);
  if (![...anchors.values()].some(Boolean)) return;
  const blocks = markdownBlocks(result.markdown, result.sections);
  const keys = blocks.map((block) =>
    textKey(
      block.kind,
      block.kind === 'heading'
        ? (block.headingPath.at(-1) ?? '')
        : block.text,
    ),
  );
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const matches = new Map(
    blocks.flatMap((block, i) => {
      const anchor =
        counts.get(keys[i]) === 1 ? anchors.get(keys[i]) : undefined;
      return anchor
        ? [[block.start, { end: block.end, anchor }] as const]
        : [];
    }),
  );
  if (!matches.size) return;

  // Some HTML normalizers reconstruct Markdown from DOM and have no engine offsets.
  const original = result.sections?.length
    ? result.sections
    : blocks.map(({ start, end }) => ({ start, end, source: {} }));
  let attached = false;
  const sections = original.map((section) => {
    const match = matches.get(section.start);
    if (
      !match ||
      match.end > section.end ||
      result.markdown.slice(match.end, section.end).trim()
    )
      return section;
    attached = true;
    return {
      ...section,
      source: { ...section.source, webAnchor: match.anchor },
    };
  });
  if (!attached) return;
  result.sections = sections;
  result.blocks = markdownBlocks(result.markdown, sections);
  result.provenance = {
    ...result.provenance,
    webAnchors: 'snapshot-dom-v1',
  };
}
