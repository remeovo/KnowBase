const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  compareOcrFields,
  prioritizeDisagreement,
} = require('./ocr-disagreement.cjs');

test('locates disagreements by unique label despite reordered lines', () => {
  const fields = compareOcrFields(
    'Device: AB-001\nOffset：−2.75 mm\nTime: 10 min',
    ['offset: 2.75 mm', 'Time: 10 hours', 'Device：ＡＢ-００１'],
  );
  assert.deepEqual(
    fields.map(({ agrees }) => agrees),
    [true, false, false],
  );
  assert.equal(fields[1].ocr.line, 2);
  assert.equal(fields[1].ocr.raw, 'Offset：−2.75 mm');
  assert.equal(fields[1].ocr.value, '-2.75 mm');
});

test('skips missing labels and duplicate labels in either engine', () => {
  assert.deepEqual(
    compareOcrFields(
      'Fee: $10\nFee: $20\nTime: 5 min\nVendor: AA\nStatus: Open',
      ['Fee: $20', 'Time: 5 min', 'Time: 6 min', 'Venaor: BB'],
    ),
    [],
  );
});

test('prioritizes an aligned mismatch and keeps the usual sample when no mismatch is eligible', () => {
  const sample = { page: 1, fields: [{ agrees: true }] };
  const mismatch = { page: 2, fields: [{ agrees: false }] };
  assert.equal(prioritizeDisagreement([sample, mismatch], sample), mismatch);
  assert.equal(prioritizeDisagreement([sample], sample), sample);
  assert.equal(prioritizeDisagreement([], undefined), undefined);
});
