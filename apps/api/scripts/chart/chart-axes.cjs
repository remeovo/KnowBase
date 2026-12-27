const { locateTick } = require('./chart-plot.cjs');

const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

function dateIndex(text) {
  const iso = /^([12]\d{3})[-–](0[1-9]|1[0-2])$/u.exec(text);
  if (iso) return Number(iso[1]) * 12 + Number(iso[2]) - 1;
  const yearFirst = /^([12]\d{3})\s+([a-z]{3})$/iu.exec(text);
  const match = /^([a-z]{3})\s+([12]\d{3})$/iu.exec(
    yearFirst ? `${yearFirst[2]} ${yearFirst[1]}` : text,
  );
  if (!match) return null;
  const month = months.indexOf(match[1].toLowerCase());
  return month < 0 ? null : Number(match[2]) * 12 + month;
}

function normalizeBoxes(rows) {
  if (!Array.isArray(rows) || rows.length > 512) return null;
  const boxes = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') return null;
    const { box, confidence, text } = row;
    if (
      !Array.isArray(box) ||
      box.length !== 4 ||
      !box.every(
        (point) =>
          Array.isArray(point) &&
          point.length === 2 &&
          point.every(Number.isFinite),
      ) ||
      typeof text !== 'string' ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1
    )
      return null;
    const left = Math.min(...box.map(([x]) => x));
    const right = Math.max(...box.map(([x]) => x));
    const top = Math.min(...box.map(([, y]) => y));
    const bottom = Math.max(...box.map(([, y]) => y));
    if (left >= right || top >= bottom) return null;
    const [start, end] = box;
    const run = end[0] - start[0];
    const rise = start[1] - end[1];
    const tickHint =
      run > 16 && rise > run * 0.45 && rise < run * 1.6
        ? end[0]
        : (left + right) / 2;
    boxes.push({
      left,
      right,
      top,
      bottom,
      x: (left + right) / 2,
      tickHint,
      y: (top + bottom) / 2,
      text: text.trim(),
      confidence,
    });
  }
  return boxes;
}

function readMonthAxis(image, grid, boxes) {
  const labels = boxes.filter(
    (box) =>
      box.tickHint >= grid.left &&
      box.tickHint <= grid.right &&
      box.top >= grid.bottom - 2 &&
      box.y >= grid.bottom + 5 &&
      box.top - grid.bottom <= (grid.bottom - grid.top) * 0.08,
  );
  if (labels.length < 3) return null;
  labels.sort((first, second) => first.tickHint - second.tickHint);
  const anchors = labels
    .map((box, index) => {
      const nearby = locateTick(image, grid, { ...box, x: box.tickHint });
      const flushLeft =
        index === 0 &&
        Math.abs(box.left - grid.left) <= (box.right - box.left) * 0.2;
      const pixel =
        nearby ??
        (flushLeft ? locateTick(image, grid, { ...box, x: grid.left }) : null);
      return { pixel, value: dateIndex(box.text), label: box.text, box };
    })
    .sort((first, second) => first.pixel - second.pixel);
  if (
    anchors.some(
      (anchor) =>
        anchor.pixel === null ||
        anchor.value === null ||
        anchor.box.confidence < 0.9,
    )
  )
    return null;
  const gap = (anchors.at(-1).pixel - anchors[0].pixel) / (anchors.length - 1);
  const segments = anchors.slice(1).map((second, index) => ({
    first: anchors[index],
    second,
    step: second.value - anchors[index].value,
  }));
  if (
    gap < 18 ||
    segments.some(
      ({ first, second, step }) => step <= 0 || second.pixel <= first.pixel,
    )
  )
    return null;
  const pixelsPerMonth =
    (anchors.at(-1).pixel - anchors[0].pixel) /
    (anchors.at(-1).value - anchors[0].value);
  if (
    segments.some(
      ({ first, second, step }) =>
        Math.abs((second.pixel - first.pixel) / step - pixelsPerMonth) >
        pixelsPerMonth * 0.05,
    )
  )
    return null;
  if (segments.some(({ step }) => step !== segments[0].step)) {
    if (pixelsPerMonth < 12) return null;
    for (const { first, second, step } of segments) {
      if (step > 12) return null;
      for (let monthOffset = 1; monthOffset < step; monthOffset++) {
        const x =
          first.pixel + ((second.pixel - first.pixel) * monthOffset) / step;
        const support = locateTick(image, grid, {
          x,
          top: grid.bottom + 5,
          left: x - 12,
          right: x + 12,
        });
        if (support === null || Math.abs(support - x) > 3) return null;
      }
    }
  }
  return { anchors, gap };
}

function readValueAxis(grid, boxes) {
  const rowGap =
    (grid.levels.at(-1) - grid.levels[0]) / (grid.levels.length - 1);
  if (
    rowGap < 12 ||
    grid.levels
      .slice(1)
      .some(
        (pixel, index) =>
          Math.abs(pixel - grid.levels[index] - rowGap) > rowGap * 0.05,
      )
  )
    return null;
  const labels = boxes.filter(
    (box) =>
      box.right <= grid.left &&
      grid.left - box.right < rowGap * 0.55 &&
      box.y >= grid.top - rowGap * 0.25 &&
      box.y <= grid.bottom + rowGap * 0.25,
  );
  if (labels.length !== grid.levels.length) return null;
  labels.sort((first, second) => first.y - second.y);
  const anchors = labels.map((box, index) => ({
    pixel: grid.levels[index],
    value: Number(box.text),
    label: box.text,
    box,
  }));
  const offset =
    anchors.reduce((sum, anchor) => sum + anchor.box.y - anchor.pixel, 0) /
    anchors.length;
  const step = anchors[0].value - anchors[1].value;
  if (
    !(step > 0) ||
    Math.abs(offset) > rowGap * 0.2 ||
    anchors.some(
      (anchor, index) =>
        !/^[+-]?\d+(?:\.\d+)?$/u.test(anchor.label) ||
        !Number.isFinite(anchor.value) ||
        anchor.box.confidence < 0.9 ||
        Math.abs(anchor.box.y - anchor.pixel - offset) > rowGap * 0.1 ||
        (index > 0 &&
          Math.abs(anchors[index - 1].value - anchor.value - step) >
            step * 0.005),
    )
  )
    return null;
  return { anchors, rowGap };
}

function adjacent(anchors, point) {
  const next = anchors.findIndex((anchor) => anchor.pixel > point);
  const first = next < 0 ? anchors.length - 2 : Math.max(0, next - 1);
  return anchors.slice(first, first + 2);
}

function readAt(anchors, point) {
  const [first, second] = adjacent(anchors, point);
  const fraction = (point - first.pixel) / (second.pixel - first.pixel);
  return {
    value: first.value + fraction * (second.value - first.value),
    anchors: [first, second],
    fraction,
  };
}

function approximateMonth(axis, point, allowRightExtension = false) {
  const reading = readAt(axis.anchors, point);
  if (
    reading.fraction < 0 ||
    reading.fraction > (allowRightExtension ? 1.54 : 1)
  )
    return null;
  const nearest = Math.round(reading.value);
  if (Math.abs(reading.value - nearest) > 0.19) return null;
  return {
    month: `${Math.floor(nearest / 12)}-${String((nearest % 12) + 1).padStart(2, '0')}`,
    fraction: reading.fraction,
    anchors: reading.anchors,
    extrapolated: reading.fraction > 1,
  };
}

module.exports = {
  normalizeBoxes,
  readMonthAxis,
  readValueAxis,
  readAt,
  approximateMonth,
};
