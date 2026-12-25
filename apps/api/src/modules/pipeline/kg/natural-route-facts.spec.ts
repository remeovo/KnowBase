import { expect, it } from 'vitest';
import { naturalRouteFacts } from './natural-route-facts';

it.each([
  '- **MongoDB 正文**存储完整 Markdown。超过限制时应复核。',
  'Markdown 正文独立写入 MongoDB 的 `document_content`。',
  'MongoDB collection `document_content` stores the Markdown body.',
])('binds the verbatim source to the typed storage edge: %s', (quote) => {
  expect(naturalRouteFacts(quote)).toEqual([
    { from: 'markdown', to: 'mongodb', kind: 'stored-in', quote },
  ]);
});

it('expands explicit shared reuse, keeps exact text, and deduplicates repeated statements', () => {
  const quote =
    'KG 与 RAG 通过同一服务复用 MongoDB `ingestion_chunks` 内的分块产物。';
  expect(naturalRouteFacts(`${quote}\n\n${quote}`)).toEqual([
    { from: 'mongodb', to: 'kg', kind: 'reused-by', quote },
    { from: 'mongodb', to: 'rag', kind: 'reused-by', quote },
  ]);
});

it.each([
  'MongoDB 不保存 Markdown。',
  'MongoDB 保存 Markdown 是计划，不代表已上线。',
  'Markdown 正文写入 MongoDB？',
  '示例：MongoDB 保存 Markdown。',
  '# 配置示例\n\nMongoDB 保存 Markdown 正文。',
  '# Legacy workflow\n\nMongoDB 保存 Markdown 正文。',
  '<!--\nMongoDB 保存 Markdown 正文。\n-->',
  '# MongoDB 保存 Markdown',
  '> MongoDB 保存 Markdown。',
  '    MongoDB 保存 Markdown。',
  '```\nMongoDB 保存 Markdown。\n```',
  'RAG 复用 MongoDB `embedding_cache` 中的分块产物。',
  'KG 复用 MongoDB `ingestion_chunks_backup` 中的分块产物。',
  'RAG 和 KG 没有复用 MongoDB ingestion_chunks 的结构分块。',
])(
  'abstains on comments, uncertainty, negatives, and unrelated facts: %s',
  (content) => {
    expect(naturalRouteFacts(content)).toEqual([]);
  },
);

it('bounds the number of evidence candidates per chunk', () => {
  const lines = Array.from(
    { length: 40 },
    (_, index) => `MongoDB 保存 Markdown。补充说明 ${index}`,
  );
  expect(naturalRouteFacts(lines.join('\n\n'))).toHaveLength(32);
});
