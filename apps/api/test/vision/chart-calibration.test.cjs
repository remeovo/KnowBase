const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { PNG } = require('pngjs');
const { calibrateChart } = require('../../scripts/chart/chart-calibration.cjs');

function fixture(options = {}) {
  const image = new PNG({ width: 520, height: 330 });
  image.data.fill(255);
  const gray = [181, 181, 181, 255];
  const red = [225, 40, 70, 255];
  const green = [40, 160, 90, 255];
  const pixel = (x, y, color) =>
    image.data.set(color, (y * image.width + x) * 4);
  const line = (first, second, color) => {
    const steps = Math.max(
      Math.abs(second[0] - first[0]),
      Math.abs(second[1] - first[1]),
    );
    for (let index = 0; index <= steps; index++) {
      const x = Math.round(first[0] + ((second[0] - first[0]) * index) / steps);
      const y = Math.round(first[1] + ((second[1] - first[1]) * index) / steps);
      pixel(x, y, color);
    }
  };
  const left = options.flushLeft ? 90 : 70;
  const right = options.right ?? 450;
  const curveLeft = options.inset ? left + 18 : left;
  const plotRight = options.inset ? right + 16 : right;
  const bottom = 267;
  const dates = options.dates ?? [
    'Jan 2024',
    'Mar 2024',
    'May 2024',
    'Jul 2024',
    'Sep 2024',
  ];
  const values = options.values ?? ['20', '15', '10', '5', '0'];
  const boxes = [];
  const label = (text, left, top, right, bottom) =>
    boxes.push({
      text,
      confidence: 0.99,
      box: [
        [left, top],
        [right, top],
        [right, bottom],
        [left, bottom],
      ],
    });
  for (const [index, text] of values.entries()) {
    const y = 55 + index * 53;
    line([left, y], [plotRight, y], gray);
    if (options.inset) line([left - 8, y], [left - 1, y], gray);
    label(text, left - 32, y - 8, left - 11, y + 8);
  }
  for (const [index, text] of dates.entries()) {
    const x =
      options.labelColumns?.[index] ??
      90 + index * 80 + (options.irregularTick && index === 2 ? 14 : 0);
    if (index !== options.missingTick) line([x, bottom], [x, bottom + 9], gray);
    if (options.angled) {
      boxes.push({
        text,
        confidence: 0.99,
        box: [
          [x - 43, bottom + 42],
          [x - 3, bottom + 3],
          [x + 9, bottom + 15],
          [x - 31, bottom + 54],
        ],
      });
      continue;
    }
    const labelOffset = options.flushLeft && index === 0 ? 21 : 0;
    label(
      text,
      x - 23 + labelOffset,
      bottom + 11,
      x + 23 + labelOffset,
      bottom + 26,
    );
  }
  for (const x of options.minorTicks ?? [])
    line([x, bottom], [x, bottom + 9], gray);
  if (options.inset) line([left, 55], [left, bottom], gray);
  const points = options.tiedPeaks
    ? [
        [curveLeft, 150],
        [130, 66],
        [167, 145],
        [210, 66],
        [310, 160],
        [right, 160],
      ]
    : [
        [curveLeft, 150],
        [150, 125],
        [options.peakColumn ?? 210, 66],
        [310, 160],
        [410, 160],
        [right, options.slopingTail ? 178 : 160],
      ];
  for (const [index, point] of points.entries()) {
    if (index > 0) line(points[index - 1], point, red);
  }
  if (options.multiSeries)
    line([left, 229], [right, 228], options.sameColor ? red : green);
  if (options.bars) {
    for (let x = 100; x < 109; x++) line([x, 198], [x, bottom - 2], red);
  }
  const bytes = PNG.sync.write(image);
  return {
    bytes,
    ocr: {
      boxes,
      imageSha256: createHash('sha256').update(bytes).digest('hex'),
    },
  };
}

test('finds pixels and reports approximate readings with original digest and tick boxes', () => {
  const { bytes, ocr } = fixture();
  const result = calibrateChart(bytes, ocr);
  assert.equal(result.status, 'calibrated');
  assert.equal(result.imageSha256, ocr.imageSha256);
  assert.equal(result.approximate, true);
  assert.equal(result.peak.month.month, '2024-04');
  assert.equal(result.peak.month.extrapolated, false);
  assert.deepEqual(
    result.peak.month.anchors.map((anchor) => [anchor.label, anchor.pixel]),
    [
      ['Mar 2024', 170],
      ['May 2024', 250],
    ],
  );
  assert.equal(result.peak.month.anchors[0].box.left, 147);
  assert.ok(
    result.peak.ordinate.value > 18.8 && result.peak.ordinate.value < 19.2,
  );
  assert.equal(result.tail.from.month, '2024-09');
  assert.equal(result.tail.endpoint.month, '2024-10');
  assert.equal(result.tail.endpoint.extrapolated, true);
  assert.equal(result.tail.lastPixel.x, 450);
});

for (const [name, options, reason] of [
  [
    'categorical labels',
    { dates: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'] },
    'unverified-month-axis',
  ],
  [
    'irregular months',
    { dates: ['Jan 2024', 'Mar 2024', 'May 2024', 'Aug 2024', 'Sep 2024'] },
    'unverified-month-axis',
  ],
  ['irregular tick spacing', { irregularTick: true }, 'unverified-month-axis'],
  ['label without a tick', { missingTick: 2 }, 'unverified-month-axis'],
  [
    'nonlinear y-axis',
    { values: ['10000', '1000', '100', '10', '1'] },
    'unverified-value-axis',
  ],
  ['two series', { multiSeries: true }, 'unverified-single-line'],
  [
    'two same-color series',
    { multiSeries: true, sameColor: true },
    'unverified-single-line',
  ],
  ['bars mixed with a line', { bars: true }, 'unverified-single-line'],
]) {
  test(`withholds calibrated facts for ${name}`, () => {
    const { bytes, ocr } = fixture(options);
    assert.deepEqual(calibrateChart(bytes, ocr), {
      status: 'unresolved',
      reason,
    });
  });
}

test('separates a supported peak from a non-flat or uncertain endpoint', () => {
  const { bytes, ocr } = fixture({ slopingTail: true });
  const result = calibrateChart(bytes, ocr);
  assert.equal(result.status, 'partial');
  assert.equal(result.peak.month.month, '2024-04');
  assert.equal(result.tail, undefined);
});

test('uses measured distances instead of assuming a midpoint', () => {
  const { bytes, ocr } = fixture({
    dates: ['Jan 2024', 'May 2024', 'Sep 2024', 'Jan 2025', 'May 2025'],
    peakColumn: 190,
  });
  const result = calibrateChart(bytes, ocr);
  assert.equal(result.peak.month.month, '2024-06');
  assert.ok(Math.abs(result.peak.month.fraction - 0.25) < 0.02);
  assert.equal(result.tail.endpoint.month, '2025-07');
});

test('separates the left axis from adjoining tick marks and follows an inset line', () => {
  const { bytes, ocr } = fixture({ inset: true });
  const result = calibrateChart(bytes, ocr);
  assert.equal(result.status, 'calibrated');
  assert.equal(result.grid.left, 70);
  assert.equal(result.grid.right, 466);
  assert.equal(result.tail.lastPixel.x, 450);
});

test('uses an actual left-edge tick for a flush-aligned ISO month', () => {
  const options = {
    flushLeft: true,
    dates: ['2024-01', '2024-03', '2024-05', '2024-07', '2024-09'],
  };
  const { bytes, ocr } = fixture(options);
  assert.equal(calibrateChart(bytes, ocr).peak.month.month, '2024-04');
  const missing = fixture({ ...options, missingTick: 0 });
  assert.equal(
    calibrateChart(missing.bytes, missing.ocr).reason,
    'unverified-month-axis',
  );
});

test('checks extra monthly tick marks before trusting unevenly labeled angled dates', () => {
  const options = {
    angled: true,
    dates: ['2024 JAN', '2024 MAY', '2024 SEP', '2024 DEC'],
    labelColumns: [90, 210, 330, 420],
    peakColumn: 240,
    slopingTail: true,
    minorTicks: [120, 150, 180, 240, 270, 300, 360, 390],
  };
  const { bytes, ocr } = fixture(options);
  assert.equal(calibrateChart(bytes, ocr).peak?.month.month, '2024-06');
  const missing = fixture({
    ...options,
    minorTicks: options.minorTicks.filter((x) => x !== 240),
  });
  assert.equal(
    calibrateChart(missing.bytes, missing.ocr).reason,
    'unverified-month-axis',
  );
});

test('withholds a tail month when the endpoint is beyond the allowed extension', () => {
  const { bytes, ocr } = fixture({ right: 488 });
  const result = calibrateChart(bytes, ocr);
  assert.equal(result.status, 'partial');
  assert.equal(result.peak.month.month, '2024-04');
  assert.equal(result.tail, undefined);
});

test('does not select a peak month when separate peak positions tie', () => {
  const { bytes, ocr } = fixture({ tiedPeaks: true });
  const result = calibrateChart(bytes, ocr);
  assert.equal(result.status, 'partial');
  assert.equal(result.peak, undefined);
  assert.equal(result.tail.endpoint.month, '2024-10');
});

test('rejects a duplicate or low-confidence date box and boxes from another image', () => {
  const { bytes, ocr } = fixture();
  assert.equal(
    calibrateChart(bytes, { ...ocr, imageSha256: 'different' }).reason,
    'ocr-image-mismatch',
  );
  assert.equal(
    calibrateChart(bytes, { ...ocr, boxes: [...ocr.boxes, ocr.boxes.at(-1)] })
      .reason,
    'unverified-month-axis',
  );
  const lowConfidence = ocr.boxes.map((box) =>
    box.text === 'May 2024' ? { ...box, confidence: 0.6 } : box,
  );
  assert.equal(
    calibrateChart(bytes, { ...ocr, boxes: lowConfidence }).reason,
    'unverified-month-axis',
  );
  assert.equal(
    calibrateChart(bytes, { ...ocr, boxes: [null] }).reason,
    'invalid-ocr-boxes',
  );
});

test('rejects invalid or oversized raster headers before decoding', () => {
  const { bytes, ocr } = fixture();
  assert.equal(
    calibrateChart(Buffer.from('not an image'), ocr).reason,
    'unsupported-image',
  );
  const oversized = Buffer.from(bytes);
  oversized.writeUInt32BE(1601, 16);
  assert.equal(calibrateChart(oversized, ocr).reason, 'unsupported-image');
});
