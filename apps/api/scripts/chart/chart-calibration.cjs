const { createHash } = require('node:crypto');
const { PNG } = require('pngjs');
const { locateGrid, traceSeries } = require('./chart-plot.cjs');
const {
  normalizeBoxes,
  readMonthAxis,
  readValueAxis,
  readAt,
  approximateMonth,
} = require('./chart-axes.cjs');

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function boundedPng(bytes) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 33 ||
    bytes.length > 2 * 1024 * 1024 ||
    !bytes.subarray(0, 8).equals(signature) ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 160 || height < 120 || width > 1600 || height > 1200) return null;
  try {
    return PNG.sync.read(bytes);
  } catch {
    return null;
  }
}

function upperTurningPoint(series, grid, axis) {
  const top = series.reduce((best, point) => (point.y < best.y ? point : best));
  const tied = series.filter((point) => point.y <= top.y + 1);
  const reading = approximateMonth(axis, top.x);
  if (
    !reading ||
    top.y - grid.top < 3 ||
    top.x - series[0].x < 4 ||
    series.at(-1).x - top.x < 4 ||
    tied.some(
      (point) => approximateMonth(axis, point.x)?.month !== reading.month,
    )
  )
    return null;
  return { pixel: top, month: reading };
}

function flatTail(series, monthAxis, valueAxis) {
  const terminal = series.at(-1);
  const lastAnchor = monthAxis.anchors.at(-1);
  if (terminal.x - lastAnchor.pixel < monthAxis.gap * 0.22) return null;
  const endpoint = approximateMonth(monthAxis, terminal.x, true);
  const from = approximateMonth(monthAxis, lastAnchor.pixel);
  const tail = series.filter(({ x }) => x >= lastAnchor.pixel);
  if (
    !endpoint ||
    !from ||
    endpoint.month === from.month ||
    Math.max(...tail.map(({ y }) => y)) - Math.min(...tail.map(({ y }) => y)) >
      Math.max(2, valueAxis.rowGap * 0.045)
  )
    return null;
  return {
    trend: 'approximately-flat',
    from,
    endpoint,
    firstPixel: tail[0],
    lastPixel: terminal,
  };
}

function calibrateChart(bytes, ocr) {
  const image = boundedPng(bytes);
  if (!image) return { status: 'unresolved', reason: 'unsupported-image' };
  const imageSha256 = createHash('sha256').update(bytes).digest('hex');
  if (ocr?.imageSha256 !== imageSha256)
    return { status: 'unresolved', reason: 'ocr-image-mismatch' };
  const boxes = normalizeBoxes(ocr.boxes);
  if (
    !boxes ||
    boxes.some(
      (box) =>
        box.left < 0 ||
        box.top < 0 ||
        box.right > image.width ||
        box.bottom > image.height,
    )
  )
    return { status: 'unresolved', reason: 'invalid-ocr-boxes' };
  const grid = locateGrid(image);
  if (!grid) return { status: 'unresolved', reason: 'unverified-grid' };
  const months = readMonthAxis(image, grid, boxes);
  if (!months) return { status: 'unresolved', reason: 'unverified-month-axis' };
  const values = readValueAxis(grid, boxes);
  if (!values) return { status: 'unresolved', reason: 'unverified-value-axis' };
  const series = traceSeries(image, grid);
  if (!series)
    return { status: 'unresolved', reason: 'unverified-single-line' };
  const turningPoint = upperTurningPoint(series, grid, months);
  const peak = turningPoint && {
    ...turningPoint,
    ordinate: readAt(values.anchors, turningPoint.pixel.y),
  };
  const tail = flatTail(series, months, values);
  if (!peak && !tail)
    return { status: 'unresolved', reason: 'unverified-key-points' };
  return {
    schema: 'regular-month-chart-experiment-v1',
    status: peak && tail ? 'calibrated' : 'partial',
    imageSha256,
    dimensions: { width: image.width, height: image.height },
    approximate: true,
    grid,
    ...(peak && { peak }),
    ...(tail && { tail }),
  };
}

module.exports = { calibrateChart };

if (require.main === module) {
  const { readFileSync, statSync } = require('node:fs');
  const [image, ocr] = process.argv.slice(2);
  if (
    !image ||
    !ocr ||
    statSync(image).size > 2 * 1024 * 1024 ||
    statSync(ocr).size > 256 * 1024
  )
    throw new Error('Expected a bounded PNG and OCR JSON');
  console.log(
    JSON.stringify(
      calibrateChart(
        readFileSync(image),
        JSON.parse(readFileSync(ocr, 'utf8')),
      ),
      null,
      2,
    ),
  );
}
