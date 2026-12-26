const core = [
  ['core', 'kh_document', 'content_id'],
  ['core', 'kh_index_head', 'generation'],
  ['core', 'kh_pipeline_outbox', null],
  ['012', 'kh_vector_route', 'collection_name'],
  ['019', 'kh_workspace_member', null],
  ['019', 'kh_document', 'workspace_id'],
  ['020', 'kh_wiki_page', 'state_version'],
  ['020', 'kh_wiki_revision', 'input_sources'],
  ['021', 'kh_wiki_book', 'structure_version'],
  ['021', 'kh_wiki_book_entry', 'position'],
  ['022', 'kh_wiki_revision', 'related_page_ids'],
  ['023', 'kh_wiki_ownership_transfer', null],
  ['024', 'kh_wiki_source_review', 'fingerprint'],
  ['025', 'kh_wiki_review_schedule', 'schedule_version'],
  ['026', 'kh_document_release', 'content_id'],
  ['027', 'kh_github_markdown_source', null],
  ['027', 'kh_github_markdown_file', 'path'],
  ['027', 'kh_document', 'source_withdrawn'],
  ['028', 'kh_workspace_answer_budget', 'requests'],
];

async function postgresSchema(client) {
  const { rows } = await client.query(
    `WITH expected AS (
       SELECT label, to_regclass(format('%I', relation)) AS oid, column_name
       FROM unnest($1::text[], $2::text[], $3::text[]) AS checks(label, relation, column_name)
     )
     SELECT label FROM expected
     WHERE NOT EXISTS (SELECT 1 FROM pg_class WHERE pg_class.oid = expected.oid AND relkind IN ('r','p'))
       OR (column_name IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM pg_attribute WHERE attrelid = expected.oid AND attname = column_name AND attnum > 0 AND NOT attisdropped
       ))
     UNION
     SELECT '023' WHERE NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conrelid = to_regclass('kh_wiki_page') AND confrelid = to_regclass('kh_user')
         AND conname = 'kh_wiki_page_author_id_fkey' AND contype = 'f' AND confdeltype = 'r' AND convalidated
     )`,
    [
      core.map(([label]) => label),
      core.map(([, relation]) => relation),
      core.map(([, , column]) => column),
    ],
  );
  return rows.map(({ label }) => label).sort();
}

const mongoIndexes = [
  ['002', 'document_content', { contentId: 1 }],
  ['003', 'ingestion_chunks', { key: 1, index: 1 }],
  ['003', 'ingestion_embeddings', { key: 1 }],
  ['004', 'document_evidence', { contentId: 1, id: 1 }],
  ['004', 'document_assets', { objectKey: 1 }],
];

async function mongoSchema(db) {
  const missing = new Set();
  for (const [label, collection, key] of mongoIndexes) {
    let indexes;
    try {
      indexes = await db.collection(collection).listIndexes().toArray();
    } catch (error) {
      if (error.code !== 26) throw error;
      indexes = [];
    }
    if (
      !indexes.some(
        (index) =>
          index.unique &&
          !index.sparse &&
          !index.partialFilterExpression &&
          JSON.stringify(index.key) === JSON.stringify(key),
      )
    )
      missing.add(label);
    if (
      label === '002' &&
      indexes.some(
        ({ name }) =>
          name === 'content_id_1' || name === 'document_id_1_version_1',
      )
    )
      missing.add(label);
  }
  return [...missing].sort();
}

module.exports = { postgresSchema, mongoSchema };
