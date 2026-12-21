const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { PNG } = require('pngjs');
const { fixture, upload, publish, remove } = require('./fixtures.cjs');
const {
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { evidenceDigest } = load('documents/evidence/evidence-manifest.js');
const { appendVisualEvidence } = load(
  'documents/parsing/vision/append-visual-evidence.js',
);
function register(ctx) {
  ctx.scenario(
    'cited-visual-description-resolves-adopted-image-and-revokes-with-document',
    async () => {
      const f = fixture('source-image');
      let doc = await upload(ctx, f);
      const keys = ['cited', 'unrelated', 'draft'].map(
        (label) => `assets/${doc.id}/${label}.png`,
      );
      const bytes = PNG.sync.write(new PNG({ width: 16, height: 16 }));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const assets = [];
      for (const key of keys) {
        await ctx.env.objects.putObject(
          'acceptance',
          key,
          bytes,
          bytes.length,
          { 'content-type': 'image/png' },
        );
        await ctx.env.db.collection('document_assets').insertOne({
          objectKey: key,
          documentId: doc.id,
          contentType: 'image/png',
          bytes: bytes.length,
          sha256,
          createdAt: new Date(),
        });
        assets.push({
          type: 'image',
          objectKey: key,
          url:
            ctx.env.baseUrl +
            '/api/v1/storage/object?key=' +
            encodeURIComponent(key),
          contentType: 'image/png',
          bytes: bytes.length,
          sha256,
        });
      }
      const units = assets.slice(0, 2).map((a, i) => ({
        schema: 'evidence-v1',
        id: 'image-' + i,
        kind: 'image',
        source: { page: 2 },
        objectKeys: [a.objectKey],
        text: i ? '同页无关图' : '引用原图',
        producer: 'm7-synthetic-fixture',
        data: { representation: 'original_image' },
      }));
      const parsed = {
        markdown: f.text.replace(f.secret, 'OCR only'),
        evidence: units,
      };
      appendVisualEvidence(
        parsed,
        units[0],
        {
          description: `${f.secret}: 731 units.`,
          facts: [],
          relations: [],
          uncertain: ['UncertainReading: 97.6 units.'],
        },
        'lifecycle-fixture-v1',
        assets[0].sha256,
      );
      await ctx.actors.owner('PUT', '/documents/' + doc.id + '/content', {
        markdown: parsed.markdown,
      });
      doc = await ctx.actors.owner('GET', '/documents/' + doc.id);
      // This test seeds parser artifacts explicitly, then runs real indexing/HTTP and stores.
      // The third asset remains an unadopted candidate and must never be returned.
      await ctx.env.db.collection('document_content').updateOne(
        { documentId: doc.id, contentId: doc.contentId },
        {
          $set: {
            assets: assets.slice(0, 2),
            evidenceManifest: {
              count: units.length,
              digest: evidenceDigest(units.map(evidenceDigest)),
            },
          },
        },
      );
      await ctx.env.db.collection('document_evidence').insertMany(
        units.map((u, i) => ({
          ...u,
          documentId: doc.id,
          contentId: doc.contentId,
          ordinal: i,
          digest: evidenceDigest(u),
        })),
      );
      // Metadata revision reuses body contentId; image lookup must still work.
      await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
        title: f.token + ' revised',
      });
      doc = await ctx.actors.owner('GET', '/documents/' + doc.id);
      doc = await publish(ctx, doc);
      const answer = await ctx.actors.reader(
        'POST',
        '/rag/answer',
        {
          question: f.secret + ' image',
          topK: 5,
        },
        201,
      );
      const cite = answer.citations.find(
        (c) => c.documentId === doc.id && c.sourceReference,
      );
      assert.ok(
        cite,
        'Actual answer must carry a current physical source reference',
      );
      const route =
        '/documents/' +
        doc.id +
        '/source?' +
        new URLSearchParams(cite.sourceReference);
      const resolved = await ctx.actors.reader('GET', route);
      assert.equal(resolved.images.length, 1);
      assert.equal(resolved.images[0].objectKey, keys[0]);
      assert.equal(resolved.images[0].evidenceId, units[0].id);
      assert.ok(resolved.excerpt.includes(f.secret));
      assert.ok(!resolved.excerpt.includes(assets[0].url));
      assert.ok(!resolved.excerpt.includes('UncertainReading'));
      const artifact = await ctx.env.db
        .collection('document_evidence')
        .findOne({
          documentId: doc.id,
          contentId: doc.contentId,
          id: units[2].id,
        });
      assert.deepEqual(artifact?.data.uncertain, [
        'UncertainReading: 97.6 units.',
      ]);
      const ticket = await ctx.actors.reader(
        'GET',
        '/storage/access?key=' + encodeURIComponent(keys[0]),
      );
      assert.equal((await fetch(ticket.url)).status, 200);
      await ctx.actors.reader(
        'GET',
        '/storage/access?key=' + encodeURIComponent(keys[2]),
        undefined,
        403,
      );
      await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
        visibility: 'PRIVATE',
      });
      await ctx.actors.reader('GET', route, undefined, 403);
      assert.equal((await fetch(ticket.url)).status, 403);
      await ctx.actors.owner('GET', route, undefined, 409);
      await remove(ctx, doc, keys);
      await ctx.actors.reader('GET', route, undefined, 404);
      assert.equal((await fetch(ticket.url)).status, 403);
      return {
        citedImages: 1,
        unrelatedSamePageExcluded: true,
        candidateAssetExcluded: true,
        oldReferenceAfterVersionChange: 409,
        revokedSourceAndTicket: 403,
        deletionCleanup: true,
        paidModelCalls: 0,
      };
    },
  );
}
module.exports = { register };
