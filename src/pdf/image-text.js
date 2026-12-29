/**
 * Text inside images: geometry between an image's pixels and the page,
 * and the pixel work to take old text out of an image.
 *
 * Pixel coordinates: (col, row), row 0 at the top of the image data, as
 * images are decoded. PDF draws an image in its unit square, mapped to the
 * page by the CTM in effect: pixel (col, row) sits at unit-square point
 * (col / width, 1 − row / height).
 *
 * Boxes inside images are stored normalized: [left, top, right, bottom] as
 * fractions of the image's width and height, measured from the top left.
 * They don't depend on the resolution the image happens to be decoded at.
 */

const EPSILON = 1e-6;

/** User-space point of an image pixel coordinate. */
export function pixelToUser(draw, col, row) {
  const [a, b, c, d, e, f] = draw.ctm;
  const u = col / draw.width;
  const v = 1 - row / draw.height;
  return [u * a + v * c + e, u * b + v * d + f];
}

/** Image pixel coordinate of a user-space point. */
export function userToPixel(draw, x, y) {
  const [a, b, c, d, e, f] = draw.ctm;
  const det = a * d - b * c;
  const u = ((x - e) * d - (y - f) * c) / det;
  const v = ((y - f) * a - (x - e) * b) / det;
  return [u * draw.width, (1 - v) * draw.height];
}

/** True if the image is drawn upright, sideways or flipped, but not skewed or at an angle. */
export function isAxisAligned(ctm) {
  const [a, b, c, d] = ctm;
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) || 1;
  return (Math.abs(b) / scale < EPSILON && Math.abs(c) / scale < EPSILON) ||
    (Math.abs(a) / scale < EPSILON && Math.abs(d) / scale < EPSILON);
}

/** Area the image covers on the page, in square points. */
export const pageArea = (draw) => Math.abs(draw.ctm[0] * draw.ctm[3] - draw.ctm[1] * draw.ctm[2]);

export const MAX_IMAGE_PIXELS = 40_000_000;

/** Images big enough to hold readable text, and drawn so they can be edited. */
export function isTextImageCandidate(draw) {
  return (
    draw.width >= 48 && draw.height >= 16 &&
    draw.width * draw.height <= MAX_IMAGE_PIXELS &&
    pageArea(draw) >= 36 * 12 && // half an inch by a sixth of an inch
    isAxisAligned(draw.ctm)
  );
}

/** The last-drawn (topmost) candidate image that covers a user-space point. */
export function imageAt(draws, [x, y]) {
  for (let i = draws.length - 1; i >= 0; i--) {
    const draw = draws[i];
    if (!isTextImageCandidate(draw)) continue;
    const [col, row] = userToPixel(draw, x, y);
    if (col >= 0 && row >= 0 && col <= draw.width && row <= draw.height) return draw;
  }
  return null;
}

// ---------- Orientation ----------

/** PDF.js viewport rotation (2×2, scale 1): user-space vector -> screen vector. */
function viewRotation(pageRotation) {
  return { 0: [1, 0, 0, -1], 90: [0, 1, 1, 0], 180: [-1, 0, 0, 1], 270: [0, -1, -1, 0] }[((pageRotation % 360) + 360) % 360];
}

const sign = (v) => (Math.abs(v) < EPSILON ? 0 : Math.sign(v));

/**
 * How to turn an image's pixels so they look the way the image appears on
 * screen (where text reads upright for OCR). Returns a 2×2 matrix of 0 and
 * ±1 that maps pixel steps (+col, +row) to screen steps, the size of the
 * turned image, and functions between both pixel spaces.
 */
export function screenOrientation(draw, pageRotation) {
  const [a, b, c, d] = draw.ctm;
  const [ra, rb, rc, rd] = viewRotation(pageRotation);
  const toScreen = ([ux, uy]) => [ra * ux + rc * uy, rb * ux + rd * uy];
  // +1 column moves along the unit square's u axis; +1 row moves down (−v).
  const colStep = toScreen([a, b]);
  const rowStep = toScreen([-c, -d]);
  const m = [sign(colStep[0]), sign(colStep[1]), sign(rowStep[0]), sign(rowStep[1])]; // [cx, cy, rx, ry]
  const { width: w, height: h } = draw;
  const swapped = m[0] === 0;
  const size = swapped ? { width: h, height: w } : { width: w, height: h };
  // Offset so every turned pixel lands inside [0, size).
  const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([col, row]) => [m[0] * col + m[2] * row, m[1] * col + m[3] * row]);
  const offset = [-Math.min(...corners.map((p) => p[0])), -Math.min(...corners.map((p) => p[1]))];
  return {
    matrix: m,
    offset,
    ...size,
    /** Turned (screen-oriented) coordinate of an image pixel coordinate. */
    toTurned: (col, row) => [m[0] * col + m[2] * row + offset[0], m[1] * col + m[3] * row + offset[1]],
    /** Image pixel coordinate of a turned coordinate (the matrix is orthogonal). */
    fromTurned: (x, y) => {
      const px = x - offset[0];
      const py = y - offset[1];
      return [m[0] * px + m[1] * py, m[2] * px + m[3] * py];
    },
  };
}

// ---------- Boxes ----------

/** Normalized box from pixel corner points (any order), padded and clamped. */
export function boxFromPixelPoints(draw, points, padding = 0) {
  const cols = points.map((p) => p[0]);
  const rows = points.map((p) => p[1]);
  const clamp = (v, max) => Math.min(max, Math.max(0, v));
  return [
    clamp(Math.min(...cols) - padding, draw.width) / draw.width,
    clamp(Math.min(...rows) - padding, draw.height) / draw.height,
    clamp(Math.max(...cols) + padding, draw.width) / draw.width,
    clamp(Math.max(...rows) + padding, draw.height) / draw.height,
  ];
}

/**
 * The part of an image under a text region (see text-layout.js), with some
 * room for anti-aliased edges. `ascent` and `descent` are in em.
 */
export function regionToImageBox(draw, region, { ascent = 0.9, descent = -0.25, padding = 0.12 } = {}) {
  const { origin, direction, up, length, size } = region;
  const at = (along, across) => [
    origin[0] + direction[0] * along + up[0] * across * size,
    origin[1] + direction[1] * along + up[1] * across * size,
  ];
  const corners = [at(0, ascent), at(length, ascent), at(0, descent), at(length, descent)].map(([x, y]) => userToPixel(draw, x, y));
  // Padding in pixels: a fraction of the text height.
  const heightPx = Math.hypot(corners[0][0] - corners[2][0], corners[0][1] - corners[2][1]);
  return boxFromPixelPoints(draw, corners, Math.max(2, padding * heightPx));
}

/** Pixel rectangle [x0, y0, x1, y1] (integers, end exclusive) of a normalized box. */
export function boxToPixels(box, width, height) {
  return [
    Math.max(0, Math.floor(box[0] * width)),
    Math.max(0, Math.floor(box[1] * height)),
    Math.min(width, Math.ceil(box[2] * width)),
    Math.min(height, Math.ceil(box[3] * height)),
  ];
}

// ---------- Pixels ----------

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Pixels just outside a rectangle, per row (left and right sides) and per
 * column (top and bottom), as medians across a band `band` pixels thick.
 * Sides that fall outside the image are null.
 */
function borders(pixels, width, height, [x0, y0, x1, y1], band) {
  const sample = (xs, ys) => {
    const out = [0, 0, 0, 0];
    for (let channel = 0; channel < 4; channel++) {
      const values = [];
      for (const y of ys) for (const x of xs) values.push(pixels[(y * width + x) * 4 + channel]);
      out[channel] = median(values);
    }
    return out;
  };
  const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
  const leftXs = range(Math.max(0, x0 - band), x0);
  const rightXs = range(x1, Math.min(width, x1 + band));
  const topYs = range(Math.max(0, y0 - band), y0);
  const bottomYs = range(y1, Math.min(height, y1 + band));
  return {
    left: leftXs.length ? range(y0, y1).map((y) => sample(leftXs, [y])) : null,
    right: rightXs.length ? range(y0, y1).map((y) => sample(rightXs, [y])) : null,
    top: topYs.length ? range(x0, x1).map((x) => sample([x], topYs)) : null,
    bottom: bottomYs.length ? range(x0, x1).map((x) => sample([x], bottomYs)) : null,
  };
}

/**
 * Paints over a rectangle of RGBA pixels with what surrounds it: each pixel
 * blends the border pixels in its row and column, weighted toward the
 * nearer sides. Text on paper, flat colour or a gentle gradient disappears
 * cleanly; text on a busy photo leaves a smooth patch.
 * @param {Uint8ClampedArray} pixels - RGBA, modified in place
 */
export function fillFromSurroundings(pixels, width, height, rect, { band = 3 } = {}) {
  const [x0, y0, x1, y1] = rect;
  if (x1 <= x0 || y1 <= y0) return;
  const { left, right, top, bottom } = borders(pixels, width, height, rect, band);
  const w = x1 - x0;
  const h = y1 - y0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const tx = (x - x0 + 0.5) / w;
      const ty = (y - y0 + 0.5) / h;
      const lerp = (p, q, t) => (p && q ? p.map((v, i) => v + (q[i] - v) * t) : p ?? q);
      const across = lerp(left?.[y - y0], right?.[y - y0], tx);
      const down = lerp(top?.[x - x0], bottom?.[x - x0], ty);
      // Short sides are closer: trust them more.
      const weightAcross = across ? 1 / w : 0;
      const weightDown = down ? 1 / h : 0;
      const total = weightAcross + weightDown;
      const i = (y * width + x) * 4;
      for (let channel = 0; channel < 4; channel++) {
        pixels[i + channel] = total
          ? ((across?.[channel] ?? 0) * weightAcross + (down?.[channel] ?? 0) * weightDown) / total
          : 255;
      }
    }
  }
}

/**
 * The background and text colours inside a rectangle: the background is the
 * typical colour around it, the text the average of the pixels that differ
 * most from that.
 * @returns {{ background: number[], ink: number[] }} RGB, 0–255
 */
export function estimateColors(pixels, width, height, rect) {
  const [x0, y0, x1, y1] = rect;
  const sides = borders(pixels, width, height, rect, 2);
  const ring = [sides.left, sides.right, sides.top, sides.bottom].filter(Boolean).flat();
  const background = [0, 1, 2].map((c) => (ring.length ? median(ring.map((p) => p[c])) : 255));
  const inside = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] < 128) continue; // transparent: not ink
      const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
      inside.push({ rgb, distance: Math.hypot(...rgb.map((v, c) => v - background[c])) });
    }
  }
  inside.sort((p, q) => q.distance - p.distance);
  const strongest = inside.slice(0, Math.max(1, Math.floor(inside.length * 0.15)));
  const ink = [0, 1, 2].map((c) => Math.round(strongest.reduce((n, p) => n + (p?.rgb[c] ?? 0), 0) / strongest.length));
  return { background, ink };
}

export const rgbToHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

// ---------- OCR results ----------

const HAS_TALL_LETTERS = /[A-Z0-9bdfhklt!?'"/\\()[\]{}|#$%&@]/;

/**
 * Turns an OCR line (in turned-image pixels) into what the editor needs: the
 * text, a region on the page, and the box to clean in the image.
 * @param {{ text: string, bbox: {x0,y0,x1,y1}, baseline: {x0,y0,x1,y1} }} line
 * @param {object} draw - the image draw (see text-layout.js)
 * @param {ReturnType<typeof screenOrientation>} orientation
 */
export function lineFromOcr(line, draw, orientation) {
  const text = line.text.replace(/\s+/g, ' ').trim();
  const { bbox, baseline } = line;
  const toUser = (x, y) => pixelToUser(draw, ...orientation.fromTurned(x, y));

  // Baseline at the left and right edges of the box, in turned pixels.
  const slope = baseline.x1 !== baseline.x0 ? (baseline.y1 - baseline.y0) / (baseline.x1 - baseline.x0) : 0;
  const baseAt = (x) => baseline.y0 + slope * (x - baseline.x0);
  const start = toUser(bbox.x0, baseAt(bbox.x0));
  const end = toUser(bbox.x1, baseAt(bbox.x1));
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const direction = length ? [(end[0] - start[0]) / length, (end[1] - start[1]) / length] : [1, 0];

  // One turned pixel upwards, in user space.
  const above = toUser(bbox.x0, baseAt(bbox.x0) - 1);
  const upLength = Math.hypot(above[0] - start[0], above[1] - start[1]) || 1;
  const up = [(above[0] - start[0]) / upLength, (above[1] - start[1]) / upLength];

  // Height above the baseline: capitals and ascenders are about 0.72 em in
  // Helvetica-like fonts, lowercase-only text about 0.53 em.
  const heightPx = Math.max(1, baseAt(bbox.x0) - bbox.y0);
  const capRatio = HAS_TALL_LETTERS.test(text) ? 0.72 : 0.53;
  const size = (heightPx * upLength) / capRatio;
  const ascent = (heightPx * upLength) / size;
  const descent = -Math.max(0, bbox.y1 - baseAt(bbox.x0)) * upLength / size;

  const padding = Math.max(2, 0.15 * (bbox.y1 - bbox.y0));
  const corners = [[bbox.x0, bbox.y0], [bbox.x1, bbox.y0], [bbox.x0, bbox.y1], [bbox.x1, bbox.y1]].map(([x, y]) => orientation.fromTurned(x, y));
  return {
    text,
    region: { origin: start, direction, up, length, size },
    ascent,
    descent,
    box: boxFromPixelPoints(draw, corners, padding),
    path: draw.path,
  };
}
