function pixel(image, x, y) {
  return image.data.subarray(
    (y * image.width + x) * 4,
    (y * image.width + x) * 4 + 4,
  );
}

function gridInk([red, green, blue, alpha]) {
  return (
    alpha === 255 &&
    Math.max(red, green, blue) <= 245 &&
    Math.max(red, green, blue) - Math.min(red, green, blue) <= 12
  );
}

function horizontalInk(image, x, y) {
  const center = pixel(image, x, y);
  if (gridInk(center)) return true;
  if (y < 2 || y + 2 >= image.height) return false;
  const [red, green, blue, alpha] = center;
  const channels = [red, green, blue];
  return (
    alpha === 255 &&
    Math.max(...channels) <= 245 &&
    Math.max(...channels) - Math.min(...channels) <= 36 &&
    Math.min(
      difference(center, pixel(image, x, y - 2)),
      difference(center, pixel(image, x, y + 2)),
    ) >= 35
  );
}

function findLeftAxis(image, grid) {
  const search = Math.ceil((grid.right - grid.left) * 0.06);
  const matches = [];
  for (
    let x = Math.max(3, grid.left - search);
    x <= Math.min(grid.right - 3, grid.left + search);
    x++
  ) {
    let ink = 0;
    for (let y = grid.top + 3; y < grid.bottom - 3; y++) {
      const center = pixel(image, x, y);
      if (
        gridInk(center) &&
        Math.min(
          difference(center, pixel(image, x - 3, y)),
          difference(center, pixel(image, x + 3, y)),
        ) >= 45
      )
        ink++;
    }
    if (ink > (grid.bottom - grid.top) * 0.82) matches.push(x);
  }
  if (!matches.length) return grid.left;
  if (matches.at(-1) - matches[0] > 4) return null;
  return Math.round((matches[0] + matches.at(-1)) / 2);
}

function locateGrid(image) {
  const rows = [];
  const minWidth = Math.ceil(image.width * 0.48);
  const maxHole = Math.ceil(image.width * 0.065);
  for (let y = 0; y < image.height; y++) {
    let columns = [];
    const keep = () => {
      if (columns.length < minWidth) return;
      const edgeRun = 8;
      const start = columns.findIndex(
        (x, index) => columns[index + edgeRun] - x <= edgeRun + 1,
      );
      const end = columns.findLastIndex(
        (x, index) => x - columns[index - edgeRun] <= edgeRun + 1,
      );
      if (start < 0 || end < start) return;
      const left = columns[start];
      const right = columns[end];
      const ink = end - start + 1;
      if (ink >= minWidth && ink >= (right - left + 1) * 0.8)
        rows.push({ y, left, right });
    };
    for (let x = 0; x < image.width; x++) {
      if (!horizontalInk(image, x, y)) continue;
      if (columns.length && x - columns.at(-1) > maxHole) {
        keep();
        columns = [];
      }
      columns.push(x);
    }
    keep();
  }
  if (rows.length < 4) return null;
  const sortedLeft = rows
    .map(({ left }) => left)
    .sort((first, second) => first - second);
  const sortedRight = rows
    .map(({ right }) => right)
    .sort((first, second) => first - second);
  const reference = {
    left: sortedLeft[Math.floor(sortedLeft.length / 2)],
    right: sortedRight[Math.floor(sortedRight.length / 2)],
  };
  const tolerance = Math.max(2, (reference.right - reference.left) * 0.03);
  if (
    rows.some(
      ({ left, right }) =>
        Math.abs(left - reference.left) > tolerance ||
        Math.abs(right - reference.right) > tolerance,
    )
  )
    return null;
  const bands = [];
  for (const row of rows) {
    const band = bands.at(-1);
    if (band && row.y === band.at(-1).y + 1) band.push(row);
    else bands.push([row]);
  }
  if (
    bands.length < 4 ||
    bands.some((band) => band.length > Math.max(3, image.height / 100))
  )
    return null;
  const levels = bands.map((band) => (band[0].y + band.at(-1).y) / 2);
  const top = bands[0][0].y;
  const bottom = bands.at(-1).at(-1).y;
  if (bottom - top < image.height * 0.3) return null;
  const grid = { ...reference, top, bottom, levels };
  const left = findLeftAxis(image, grid);
  return left === null ? null : { ...grid, left };
}

function difference(first, second) {
  return (
    Math.abs(first[0] - second[0]) +
    Math.abs(first[1] - second[1]) +
    Math.abs(first[2] - second[2])
  );
}

function locateTick(image, grid, box) {
  const offset = Math.min(10, (box.right - box.left) / 4);
  const aboveLabel = Math.min(box.top + 5, grid.bottom + 13, image.height - 1);
  const matches = [];
  for (
    let x = Math.max(3, grid.left, Math.ceil(box.x - offset));
    x <= Math.min(image.width - 4, grid.right, Math.floor(box.x + offset));
    x++
  ) {
    let run = 0;
    for (let y = grid.bottom + 2; y <= aboveLabel; y++) {
      const center = pixel(image, x, y);
      const rib =
        Math.min(
          difference(center, pixel(image, x - 3, y)),
          difference(center, pixel(image, x + 3, y)),
        ) >= 20;
      if (!rib) break;
      run++;
    }
    if (run >= 3) matches.push(x);
  }
  if (!matches.length || matches.at(-1) - matches[0] > 3) return null;
  return (matches[0] + matches.at(-1)) / 2;
}

function chroma([red, green, blue, alpha]) {
  if (alpha !== 255) return null;
  const floor = Math.min(red, green, blue);
  const range = Math.max(red, green, blue) - floor;
  return range >= 55
    ? [red, green, blue].map((value) =>
        Math.round(((value - floor) / range) * 100),
      )
    : null;
}

function traceSeries(image, grid) {
  const columns = [];
  const palette = new Map();
  const height = grid.bottom - grid.top;
  for (let x = grid.left; x <= grid.right; x++) {
    let first = -1;
    let last = -1;
    for (let y = grid.top; y <= grid.bottom; y++) {
      const color = chroma(pixel(image, x, y));
      if (!color) continue;
      if (last >= 0 && y - last > 2) return null;
      if (first < 0) first = y;
      last = y;
      const key = color.join(',');
      const entry = palette.get(key);
      if (entry) entry.count++;
      else palette.set(key, { color, count: 1 });
    }
    if (first < 0) continue;
    if (last - first + 1 > height * 0.08) return null;
    columns.push({ x, y: (first + last) / 2, first, last });
  }
  const inset = (grid.right - grid.left + 1) * 0.055;
  if (
    !columns.length ||
    columns[0].x - grid.left > inset ||
    grid.right - columns.at(-1).x > inset
  )
    return null;
  if (
    columns
      .slice(1)
      .some(
        (point, index) =>
          point.x - columns[index].x !== 1 ||
          Math.max(
            point.first - columns[index].last,
            columns[index].first - point.last,
          ) > 1,
      )
  )
    return null;
  const thickColumns = columns.filter((point, index) => {
    const before = columns[Math.max(0, index - 1)];
    const after = columns[Math.min(columns.length - 1, index + 1)];
    const slope = (after.y - before.y) / (after.x - before.x);
    const normalWidth = (point.last - point.first + 1) / Math.hypot(1, slope);
    return normalWidth > Math.max(4, height * 0.019);
  });
  if (thickColumns.length > columns.length * 0.035) return null;
  const colors = [...palette.values()].sort(
    (first, second) => second.count - first.count,
  );
  const stroke = colors[0].color;
  if (
    colors.some(
      ({ color, count }) =>
        count >= columns.length * 0.02 && difference(color, stroke) > 35,
    )
  )
    return null;
  return columns.map(({ x, y }) => ({ x, y }));
}

module.exports = { locateGrid, locateTick, traceSeries };
