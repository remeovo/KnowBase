const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { eventually } = require('./environment.cjs');

function fixture(label = 'scope') {
  const token = label + '-' + randomUUID().slice(0, 8);
  const secret = 'FactCanary-' + randomUUID();
  return {
    token,
    secret,
    originalSecret: secret,
    text: `GateSeed-${token} links GateTarget-${token}. ${secret}: 731 units.`,
  };
}
async function upload(
  { env, actors },
  f,
  visibility = 'PUBLIC',
  team = 'quality',
) {
  const form = new FormData();
  form.set('file', new Blob([f.text]), f.token + '.txt');
  form.set('title', f.token);
  form.set('team', team);
  form.set('visibility', visibility);
  const doc = await actors.owner('POST', '/documents', form, 201);
  return env.ready(actors.owner, doc.id);
}
async function publish({ env, actors }, doc) {
  const route = '/documents/' + doc.id;
  await actors.owner('POST', route + '/submit-review', {}, 201);
  await actors.admin('POST', route + '/review', { approved: true }, 201);
  const current = await actors.owner('GET', route);
  await env.published(doc.id, current.version);
  return current;
}
async function remove(
  { env, actors },
  doc,
  extraKeys = [],
  actor = actors.owner,
) {
  const keys = [
    doc.storageKey,
    ...extraKeys,
    ...(await env.db
      .collection('document_assets')
      .distinct('objectKey', { documentId: doc.id })),
  ];
  await actor('DELETE', '/documents/' + doc.id, undefined, 204);
  await eventually(
    async () => {
      for (const name of [
        'document_content',
        'document_evidence',
        'document_assets',
        'ingestion_chunks',
        'ingestion_embeddings',
      ])
        if (
          await env.db.collection(name).countDocuments({ documentId: doc.id })
        )
          return false;
      for (const [index, field] of [
        ['acceptance_chunks', 'document_id'],
        ['acceptance_documents', 'id'],
      ])
        if (
          (await env.elastic.indices.exists({ index })) &&
          (
            await env.elastic.count({
              index,
              query: { term: { [field]: doc.id } },
            })
          ).count
        )
          return false;
      const session = env.graph.session();
      try {
        const r = await session.run(
          'MATCH (n) WHERE n.documentId=$id OR (n:KnowledgeDocument AND n.id=$id) RETURN count(n) AS count',
          { id: doc.id },
        );
        if (r.records[0].get('count').toNumber()) return false;
      } finally {
        await session.close();
      }
      for (const key of keys) {
        try {
          await env.objects.statObject('acceptance', key);
          return false;
        } catch (e) {
          if (!['NoSuchKey', 'NotFound'].includes(e.code)) throw e;
        }
      }
      return true;
    },
    'all document data and source cleanup',
    45000,
  );
  const heads = await env.source.query(
    'SELECT * FROM kh_index_head WHERE document_id=$1',
    [doc.id],
  );
  assert.equal(heads.length, 3);
  assert.ok(heads.every((h) => h.deleted && h.generation === null));
}
async function asset(env, doc, contentId, label) {
  const key = `assets/${doc.id}/${label}.txt`;
  const bytes = Buffer.from('Synthetic asset ' + label);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await env.objects.putObject('acceptance', key, bytes, bytes.length, {
    'content-type': 'text/plain',
    sha256,
  });
  await env.db.collection('document_assets').insertOne({
    objectKey: key,
    documentId: doc.id,
    contentType: 'text/plain',
    bytes: bytes.length,
    sha256,
    createdAt: new Date(),
  });
  await env.db.collection('document_content').updateOne(
    { documentId: doc.id, contentId },
    {
      $push: {
        assets: {
          type: 'attachment',
          objectKey: key,
          url: '/api/v1/storage/object?key=' + encodeURIComponent(key),
          contentType: 'text/plain',
          bytes: bytes.length,
          sha256,
        },
      },
    },
  );
  return key;
}
async function findSource(actor, document, query) {
  const { items } = await actor(
    'POST',
    '/search/hybrid',
    { query, topK: 5 },
    201,
  );
  const source = items.find((item) => item.documentId === document.id);
  assert.equal(source?.sourceReference?.version, document.version);
  return { documentId: document.id, reference: source.sourceReference };
}

async function readCitation(actor, { documentId, reference }, status = 200) {
  return actor(
    'GET',
    `/documents/${documentId}/source?${new URLSearchParams(reference)}`,
    undefined,
    status,
  );
}

module.exports = {
  fixture,
  upload,
  publish,
  remove,
  asset,
  findSource,
  readCitation,
};
