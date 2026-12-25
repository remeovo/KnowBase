const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');

async function activePages(env, manifest, fixture, titles) {
  const { MarkdownParser } = load(
    'documents/parsing/parsers/markdown.parser.js',
  );
  const { MarkdownChunkerService } = load(
    'pipeline/chunk/markdown-chunker.service.js',
  );
  const parser = new MarkdownParser();
  const chunker = new MarkdownChunkerService(
    new ConfigService({ RAG_CHUNK_SIZE: '1000', RAG_CHUNK_OVERLAP: '150' }),
  );
  const rows = await env.source.query(
    `SELECT d.id, d.title, d.content_id AS "contentId", d.version, h.generation
     FROM kh_document d JOIN kh_index_head h ON h.document_id=d.id AND h.version=d.version
     WHERE d.id=ANY($1::uuid[]) AND d.team='quality' AND d.status='PUBLISHED'
       AND h.pipeline='rag' AND NOT h.deleted ORDER BY d.title`,
    [Object.keys(titles)],
  );
  const expected = Object.values(titles)
    .filter((title) => !fixture.restricted.includes(title))
    .sort();
  assert.deepEqual(rows.map(({ title }) => title).sort(), expected);
  return Promise.all(
    rows.map(async ({ id, title, version, generation, contentId }) => {
      const input = await parser.parse(
        Buffer.from(fixture.documents[title]),
        `${title}.md`,
        {},
      );
      const rebuilt = await chunker.splitStructured(input.markdown);
      assert.ok(rebuilt.length > 0 && rebuilt.length <= 100, title);
      const { hits } = await env.elastic.search({
        index: 'acceptance_chunks',
        size: 100,
        track_total_hits: true,
        sort: [{ chunk_index: 'asc' }],
        query: { term: { generation_id: generation } },
      });
      assert.equal(hits.total.value, rebuilt.length, title);
      assert.equal(hits.hits.length, rebuilt.length, title);
      return {
        title,
        url: `/${manifest.documents[title].path.replace(/\/?(?:_index)?\.md$/u, '')}/`,
        chunks: hits.hits.map(({ _source: indexed, _id }, chunkIndex) => {
          const { headingPath, content } = rebuilt[chunkIndex];
          assert.deepEqual(
            [
              indexed.document_id,
              indexed.document_version,
              indexed.generation_id,
              indexed.chunk_index,
              indexed.content,
            ],
            [id, version, generation, chunkIndex, content],
            title,
          );
          assert.equal(
            _id,
            `${id}:v${version}:c${chunkIndex}:${generation}`,
            title,
          );
          return {
            title,
            headingPath,
            content,
            documentId: id,
            documentVersion: version,
            chunkId: _id,
            chunkIndex,
            sources: ['keyword'],
            sourceReference: { contentId, version, generation, chunkIndex },
          };
        }),
      };
    }),
  );
}

module.exports = { activePages };
