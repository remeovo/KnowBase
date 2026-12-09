import { createHash } from 'node:crypto';
import {
  DocumentBlock,
  tableSourceForRows,
} from '../../ingestion/document-structure';
import { blockFragments } from './block-fragments';
import { ChunkOptions, StructuredChunk } from './chunk.types';
import { structuredTableFragments } from './table-fragments';
import { TableFragment } from './table-cell-fragments';

export const CHUNK_STRATEGY = 'structure-v5';

export async function structuredChunks(
  blocks: DocumentBlock[],
  options: ChunkOptions,
): Promise<StructuredChunk[]> {
  const output: StructuredChunk[] = [];
  let pending:
    | {
        scope: string;
        prefix: string;
        path: string[];
        body: string;
        ranges: StructuredChunk['ranges'];
      }
    | undefined;
  const strategy = `${CHUNK_STRATEGY}:${options.size}:${options.overlap}`;
  const flush = () => {
    if (!pending) return;
    const content = pending.prefix + pending.body;
    output.push({
      content,
      embeddingText: content,
      headingPath: pending.path,
      ranges: pending.ranges,
      contentHash: createHash('sha256').update(content).digest('hex'),
      strategy,
    });
    pending = undefined;
  };
  for (const block of blocks) {
    if (block.kind === 'heading') {
      flush();
      continue;
    }
    const source = tableSourceForRows(block.source);
    const headingPath = source?.pdfFooter ? [] : block.headingPath;
    const scope = JSON.stringify([
      headingPath,
      source
        ? [
            source.page,
            source.slide,
            source.sheet,
            source.partition,
            source.pdfFooter,
            source.webAnchor,
          ]
        : null,
    ]);
    // Prefer the closest heading when a long ancestor would exhaust the context.
    const titles: string[] = [];
    let remaining = Math.floor(options.size / 2) - 2;
    for (let i = headingPath.length - 1; i >= 0 && remaining > 0; i--) {
      const title = `${'#'.repeat(i + 1)} ${headingPath[i]}`;
      if (title.length > remaining && titles.length) break;
      titles.unshift(title.slice(0, remaining));
      remaining -= title.length + 1;
    }
    let prefix = titles.join('\n');
    if (prefix) prefix += '\n\n';
    const budget = options.size - prefix.length;
    const chartLabel =
      block.table && source?.slideChart
        ? `图表 ${source.slideChart}\n\n`
        : '';
    const fragments: Array<Partial<TableFragment> & { text: string }> =
      block.table
        ? structuredTableFragments(block.table, budget)
        : (await blockFragments(block, budget, options.overlap)).map(
            (text) => ({
              text,
              rowStart: undefined,
              rowEnd: undefined,
            }),
          );
    for (const fragment of fragments) {
      // Keep the complete table fragment when the derived label would exceed the budget.
      const body =
        chartLabel.length + fragment.text.length <= budget
          ? chartLabel + fragment.text
          : fragment.text;
      const range = {
        start: block.start,
        end: block.end,
        ...(source ? { source } : {}),
        ...(block.table
          ? {
              source: {
                ...tableSourceForRows(
                  block.source,
                  fragment.rowStart,
                  fragment.rowEnd,
                ),
                tableId: block.table.id,
                ...(block.table.format !== 'markdown' ||
                block.table.rowCount !== block.source?.rowEnd ||
                block.table.columnCount !== block.source?.worksheetColumns
                  ? { worksheetColumns: undefined }
                  : {}),
                tableRowStart: fragment.rowStart,
                tableRowEnd: fragment.rowEnd,
                ...(fragment.column === undefined
                  ? {}
                  : {
                      tableColumn: fragment.column,
                      tableCellStart: fragment.cellStart,
                      tableCellEnd: fragment.cellEnd,
                    }),
              },
            }
          : {}),
      };
      if (
        block.kind === 'table' ||
        block.kind === 'code' ||
        block.kind === 'equation'
      ) {
        flush();
        pending = {
          scope,
          prefix,
          path: headingPath,
          body,
          ranges: [range],
        };
        flush();
        continue;
      }
      if (
        pending &&
        (pending.scope !== scope ||
          pending.body.length + body.length + 2 > budget)
      )
        flush();
      if (!pending)
        pending = {
          scope,
          prefix,
          path: headingPath,
          body,
          ranges: [range],
        };
      else {
        pending.body += '\n\n' + body;
        pending.ranges.push(range);
      }
    }
  }
  flush();
  return output;
}
