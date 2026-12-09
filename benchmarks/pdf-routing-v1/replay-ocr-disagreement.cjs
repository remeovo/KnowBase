const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { load } = require('../../apps/api/test/ingestion/runtime.cjs');
const {
  compareOcrFields,
  prioritizeDisagreement,
} = require('./ocr-disagreement.cjs');
const { pdfReviewCandidates, pdfReviewInput, maxPdfReviewCalls } = load(
  'documents/parsing/vision/pdf-review-candidates.js',
);

// Freeze these labeled readings independently of the route selected by either policy.
const controls = [
  ['mixed.pdf', 1, 'Inspection interval', '27 minutes', '72 minutes'],
  ['mixed.pdf', 2, 'Sensor Delta offset', '-2.75 mm', '2.75 mm'],
  ['mixed.pdf', 3, 'Dispatch window', '32 minutes', '32 hours'],
  ['mixed.pdf', 4, 'Remote station limit', '46 minutes', '64 minutes'],
  ['inspection-slips.pdf', 2, 'Response limit', '53 minutes', '35 minutes'],
];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));

async function loadDocuments(plan, readsRoot, imagesRoot) {
  const documents = [];
  const imagePlan = await readJson(path.join(imagesRoot, 'jpeg-plan.json'));
  for (const entry of plan.documents.filter((item) => !item.variant)) {
    const ordinary = [];
    if (entry.ocrPages.length) {
      const folder = path.join(readsRoot, entry.id);
      assert.equal(
        sha256(await fs.readFile(path.join(folder, 'original.pdf'))),
        entry.originalSha256,
      );
      const primary = await readJson(path.join(folder, 'ocr.json'));
      assert.deepEqual(
        primary.map(({ page }) => page),
        entry.ocrPages,
      );
      for (const region of entry.regions.filter(
        ({ kind }) => kind === 'sample',
      )) {
        const { page } = region;
        assert.equal(region.id, `offline-page-${page}`);
        const { blocks } = primary.find((item) => item.page === page);
        const text = blocks
          .filter(
            ({ type }) => !['header', 'footer', 'page_number'].includes(type),
          )
          .map(({ content }) => content)
          .filter(Boolean)
          .join('\n');
        assert.equal(sha256(text), region.ocrSha256);
        const image = imagePlan.find(
          (item) => item.document === entry.id && item.page === page,
        );
        assert.equal(image.originalSha256, entry.originalSha256);
        const bytes = await fs.readFile(path.join(imagesRoot, image.jpeg));
        assert.equal(sha256(bytes), region.imageSha256);
        const secondary = await readJson(path.join(folder, `${page}.json`));
        ordinary.push({
          id: region.id,
          page,
          text,
          bytes,
          lines: secondary.rows.map(({ text: line }) => line),
        });
      }
    }
    documents.push({
      id: entry.id,
      ordinary,
      structural: entry.selected.filter(({ kind }) => kind === 'structure')
        .length,
    });
  }
  return documents;
}

function compareRoutes(document, ordinary) {
  const regions = ordinary.map(({ id, text, page }) => ({
    id,
    text,
    source: { page },
    objectKeys: [id],
    data: { pdfOcrReview: 'sample' },
  }));
  const inputs = new Map(
    ordinary.map(({ id, bytes }) => [id, { bytes, mime: 'image/jpeg' }]),
  );
  const baseline = pdfReviewCandidates(regions, inputs)[0];
  const pages = ordinary
    .filter(({ id }) =>
      pdfReviewInput(
        regions.find((region) => region.id === id),
        inputs,
      ),
    )
    .map(({ page, text, lines }) => ({
      page,
      fields: compareOcrFields(text, lines),
    }));
  const sample = pages.find(({ page }) => page === baseline?.source.page);
  const candidate = prioritizeDisagreement(pages, sample);
  const baselineCalls = document.structural + Number(Boolean(sample));
  const candidateCalls = document.structural + Number(Boolean(candidate));
  assert.equal(baselineCalls, candidateCalls);
  assert.ok(candidateCalls <= maxPdfReviewCalls);
  return {
    baselinePage: sample?.page ?? null,
    candidatePage: candidate?.page ?? null,
    calls: baselineCalls,
    pages,
  };
}

function replaceValue(text, label, before, after) {
  const original = `${label}: ${before}`;
  assert.equal(
    text.split(original).length,
    2,
    `Expected exactly one reading for ${label}`,
  );
  return text.replace(original, `${label}: ${after}`);
}

function replayControl(documents, spec, scenario) {
  const [id, page, label, gold, wrong] = spec;
  const document = documents.find((item) => item.id === id);
  const baselineField = compareRoutes(document, document.ordinary)
    .pages.find((item) => item.page === page)
    .fields.find((item) => item.label === label.toLowerCase());
  assert.equal(baselineField.ocr.value, gold + '.');
  assert.equal(baselineField.independent.value, gold + '.');
  const ordinary = document.ordinary.map((item) => {
    if (item.page !== page) return item;
    return {
      ...item,
      text:
        scenario === 'secondary-only'
          ? item.text
          : replaceValue(item.text, label, gold, wrong),
      lines:
        scenario === 'primary-only'
          ? item.lines
          : item.lines.map((line) =>
              compareOcrFields(`${label}: ${gold}.`, [line]).length
                ? `${label}: ${wrong}.`
                : line,
            ),
    };
  });
  const { baselinePage, candidatePage, calls, pages } = compareRoutes(
    document,
    ordinary,
  );
  const field = pages
    .find((item) => item.page === page)
    .fields.find((item) => item.label === label.toLowerCase());
  assert.equal(field.agrees, scenario === 'both');
  return {
    scenario,
    id,
    page,
    label,
    gold,
    wrong,
    baselinePage,
    candidatePage,
    calls,
    disagreement: !field.agrees,
  };
}

async function main([planFile, readsRoot, imagesRoot, output]) {
  const plan = await readJson(planFile);
  const documents = await loadDocuments(plan, readsRoot, imagesRoot);
  const frozen = documents.map((doc) => ({
    id: doc.id,
    ...compareRoutes(doc, doc.ordinary),
  }));
  assert.deepEqual(
    frozen.map(({ id, baselinePage }) => [id, baselinePage]),
    plan.documents
      .filter((item) => !item.variant)
      .map(({ id, selected }) => [
        id,
        selected.find(({ kind }) => kind === 'sample')?.page ?? null,
      ]),
  );
  const cases = controls.flatMap((spec) =>
    ['primary-only', 'secondary-only', 'both'].map((scenario) =>
      replayControl(documents, spec, scenario),
    ),
  );
  const outputData = {
    schema: 'pdf-ocr-disagreement-replay-v1',
    frozen,
    cases,
    vlmCalls: 0,
  };
  await fs.writeFile(output, JSON.stringify(outputData, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.table(
    cases.map(
      ({ scenario, id, page, baselinePage, candidatePage, disagreement }) => ({
        scenario,
        id,
        page,
        baselinePage,
        candidatePage,
        disagreement,
      }),
    ),
  );
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
