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

/** A small seeded random number generator (mulberry32), so edits repeat exactly. */
function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The value below which `fraction` of a histogram's samples fall. */
function percentile(histogram, total, fraction) {
  let seen = 0;
  for (let value = 0; value < histogram.length; value++) {
    seen += histogram[value];
    if (seen >= fraction * total) return value;
  }
  return histogram.length - 1;
}

/**
 * Takes a line of text out of a picture. Inside `rect`, the ink that
 * belongs to the text in `core` is painted over with paper taken from around
 * it. Ink that only reaches into `rect` stays: the tops and tails of the
 * lines above and below in a dense paragraph, and rules such as table
 * borders and underlines. The paper keeps its grain, so the patch doesn't
 * show. Where there's no clear ink (text on a photo, say), the rectangle is
 * filled from its surroundings instead (fillFromSurroundings).
 * @param {Uint8ClampedArray} pixels - RGBA, modified in place
 * @param {number} width
 * @param {number} height
 * @param {number[]} rect - pixel rectangle [x0, y0, x1, y1] to clean
 * @param {number[]} [core] - the text's own box, without padding
 */
export function eraseText(pixels, width, height, rect, core = rect) {
  const [x0, y0, x1, y1] = rect;
  if (x1 <= x0 || y1 <= y0) return;
  // The text's height: the short side of its box (lines can run sideways).
  const size = Math.max(1, Math.min(core[2] - core[0], core[3] - core[1]));
  // Examined: the rectangle and a margin around it, to see where ink goes on.
  const margin = Math.max(3, Math.round(size / 2));
  const ex0 = Math.max(0, x0 - margin);
  const ey0 = Math.max(0, y0 - margin);
  const ex1 = Math.min(width, x1 + margin);
  const ey1 = Math.min(height, y1 + margin);
  const ew = ex1 - ex0;
  const eh = ey1 - ey0;
  const n = ew * eh;
  const at = (k) => ((ey0 + Math.floor(k / ew)) * width + ex0 + (k % ew)) * 4;
  const inBox = (box, k) => {
    const x = ex0 + (k % ew);
    const y = ey0 + Math.floor(k / ew);
    return x >= box[0] && x < box[2] && y >= box[1] && y < box[3];
  };

  const lum = new Uint8Array(n);
  const inside = new Uint32Array(256);
  const around = new Uint32Array(256);
  let insideCount = 0;
  let aroundCount = 0;
  for (let k = 0; k < n; k++) {
    const i = at(k);
    const value = pixels[i + 3] < 128 ? 255 : Math.round(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
    lum[k] = value;
    if (inBox(rect, k)) {
      inside[value] += 1;
      insideCount += 1;
    } else {
      around[value] += 1;
      aroundCount += 1;
    }
  }
  // Paper is what mostly surrounds the text; ink is the far end inside.
  const paper = aroundCount ? percentile(around, aroundCount, 0.5) : percentile(inside, insideCount, 0.8);
  const darkest = percentile(inside, insideCount, 0.02);
  const lightest = percentile(inside, insideCount, 0.98);
  const darkInk = paper - darkest >= lightest - paper;
  const contrast = darkInk ? paper - darkest : lightest - paper;
  if (contrast < 40) {
    fillFromSurroundings(pixels, width, height, rect);
    return;
  }
  const inkiness = (k) => (darkInk ? paper - lum[k] : lum[k] - paper);
  const isInk = (k) => inkiness(k) > contrast / 2;

  // Pieces of ink (8-connected), and how much of each lies in the text's box.
  // A piece that runs on past the examined area belongs to something
  // bigger: a neighbouring line its letters touch, say.
  const open = [ex0 > 0, ey0 > 0, ex1 < width, ey1 < height]; // left, top, right, bottom
  const label = new Int32Array(n).fill(-1);
  const pieces = [];
  const stack = [];
  for (let start = 0; start < n; start++) {
    if (label[start] !== -1 || !isInk(start)) continue;
    const piece = { count: 0, inCore: 0, runsOn: false };
    label[start] = pieces.length;
    pieces.push(piece);
    stack.push(start);
    while (stack.length) {
      const k = stack.pop();
      const x = k % ew;
      const y = (k - x) / ew;
      piece.count += 1;
      if (inBox(core, k)) piece.inCore += 1;
      if ((x === 0 && open[0]) || (y === 0 && open[1]) || (x === ew - 1 && open[2]) || (y === eh - 1 && open[3])) piece.runsOn = true;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= eh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= ew) continue;
          const m = ny * ew + nx;
          if (label[m] === -1 && isInk(m)) {
            label[m] = label[k];
            stack.push(m);
          }
        }
      }
    }
  }
  // Rules stay, whatever touches them: ink in a run across the line longer
  // than the text is tall (a column border), or in a long run along it
  // outside the text's band (an underline, a row border).
  const rule = new Uint8Array(n);
  const acrossX = core[2] - core[0] < core[3] - core[1]; // sideways text: lines run down the image
  const tall = 1.3 * size;
  const long = 2.5 * size;
  const outsideBand = (x, y) => (acrossX ? x < core[0] - ex0 || x >= core[2] - ex0 : y < core[1] - ey0 || y >= core[3] - ey0);
  const markRuns = (byRow, minimum, where) => {
    const [outer, inner] = byRow ? [eh, ew] : [ew, eh];
    for (let a = 0; a < outer; a++) {
      let start = -1;
      for (let b = 0; b <= inner; b++) {
        const k = byRow ? a * ew + b : b * ew + a;
        if (b < inner && isInk(k)) {
          if (start < 0) start = b;
          continue;
        }
        if (start >= 0 && b - start >= minimum) {
          for (let c = start; c < b; c++) {
            const m = byRow ? a * ew + c : c * ew + a;
            const [x, y] = [m % ew, Math.floor(m / ew)];
            if (!where || where(x, y)) rule[m] = 1;
          }
        }
        start = -1;
      }
    }
  };
  markRuns(acrossX, tall, null); // across the line: rows for sideways text, columns otherwise
  markRuns(!acrossX, long, outsideBand);

  // Erased: whole pieces that are mostly the text's; of pieces that run on,
  // only what's inside the text's box.
  const WHOLE = 1;
  const INSIDE = 2;
  const erase = pieces.map((piece) => {
    if (piece.inCore === 0) return 0;
    if (piece.runsOn) return INSIDE;
    return piece.inCore >= piece.count / 2 ? WHOLE : 0;
  });
  const erased = (k) => label[k] >= 0 && !rule[k] && (erase[label[k]] === WHOLE || (erase[label[k]] === INSIDE && inBox(core, k)));

  // What to paint: the text's ink, and the soft edge around it.
  const mask = new Uint8Array(n);
  const reach = Math.max(1, Math.round(size * 0.06));
  for (let k = 0; k < n; k++) {
    if (!erased(k)) continue;
    const x = k % ew;
    const y = (k - x) / ew;
    for (let dy = -reach; dy <= reach; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= eh) continue;
      for (let dx = -reach; dx <= reach; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= ew) continue;
        const m = ny * ew + nx;
        if (label[m] >= 0 ? erased(m) : inkiness(m) > contrast * 0.12) mask[m] = 1;
      }
    }
  }

  // Paper to paint with, in slices along the line, so that a tint or shadow
  // across the page carries on through the patch.
  const alongX = x1 - x0 >= y1 - y0;
  const slice = Math.max(4, size);
  const slices = [];
  for (let k = 0; k < n; k++) {
    if (mask[k] || label[k] >= 0 || inkiness(k) > contrast * 0.1) continue;
    const s = Math.floor((alongX ? k % ew : Math.floor(k / ew)) / slice);
    (slices[s] ??= []).push(at(k));
  }
  const random = randomFrom(x0 * 73856093 ^ y0 * 19349663 ^ x1 * 83492791 ^ y1);
  for (let k = 0; k < n; k++) {
    if (!mask[k]) continue;
    const s = Math.floor((alongX ? k % ew : Math.floor(k / ew)) / slice);
    let source = null;
    for (let d = 0; !source && d <= slices.length; d++) source = slices[s - d]?.length ? slices[s - d] : slices[s + d]?.length ? slices[s + d] : null;
    const i = at(k);
    if (!source) {
      pixels.fill(255, i, i + 4);
      continue;
    }
    const from = source[Math.floor(random() * source.length)];
    for (let channel = 0; channel < 4; channel++) pixels[i + channel] = pixels[from + channel];
  }
}

/**
 * The background and text colours inside a rectangle: the background is the
 * typical colour around it, the text the average of the pixels that differ
 * most from that (the cores of the strokes, not their blurred edges).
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
  const strongest = inside.slice(0, Math.max(1, Math.floor(inside.length * 0.06)));
  const ink = [0, 1, 2].map((c) => Math.round(strongest.reduce((n, p) => n + (p?.rgb[c] ?? 0), 0) / strongest.length));
  return { background, ink };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Adds the image's resolution to a PNG (a pHYs chunk right after IHDR).
 * Tesseract judges text sizes by resolution, and its script detection
 * reads it only from the image.
 * @param {Uint8Array} png
 * @param {number} dpi
 */
export function withPngResolution(png, dpi) {
  const IHDR_END = 8 + 25; // signature, then IHDR: length, type, 13 bytes, CRC
  const perMeter = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  view.setUint32(8, perMeter);
  view.setUint32(12, perMeter);
  chunk[16] = 1; // unit: metre
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, IHDR_END));
  out.set(chunk, IHDR_END);
  out.set(png.subarray(IHDR_END), IHDR_END + chunk.length);
  return out;
}

export const rgbToHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

// ---------- OCR results ----------

const HAS_TALL_LETTERS = /[A-Z0-9bdfhklt!?'"/\\()[\]{}|#$%&@]/;
const NO_BASELINE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Yi}]/u;

/** Guessed ink extents (em) for Latin text, when the real ones are unknown. */
function guessInk(text) {
  return { top: HAS_TALL_LETTERS.test(text) ? 0.72 : 0.53, bottom: /[gjpqy,;]/.test(text) ? -0.21 : 0, left: 0 };
}

/**
 * Whether a rule (such as a table's column border) crosses a rectangle of
 * the turned image from top to bottom: some column in it is dark for
 * nearly its whole height. Letters never are; their strokes are shorter
 * than the line they sit in.
 * @param {ImageData} pixels - the image as decoded
 * @param {ReturnType<typeof screenOrientation>} orientation
 * @param {number[]} rect - [x0, y0, x1, y1] in turned pixels
 */
export function hasRule(pixels, orientation, [x0, y0, x1, y1]) {
  const { data, width, height } = pixels;
  const top = Math.floor(y0);
  const bottom = Math.ceil(y1);
  if (bottom - top < 4 || x1 <= x0) return false;
  const lum = (x, y) => {
    const [col, row] = orientation.fromTurned(x + 0.5, y + 0.5).map(Math.floor);
    if (col < 0 || row < 0 || col >= width || row >= height) return 255;
    const i = (row * width + col) * 4;
    return data[i + 3] < 128 ? 255 : 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };
  const columns = [];
  const samples = [];
  for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
    const column = [];
    for (let y = top; y < bottom; y++) column.push(lum(x, y));
    columns.push(column);
    samples.push(...column);
  }
  // A gap between words is mostly paper, with at most a thin rule in it.
  samples.sort((a, b) => a - b);
  const paper = samples[Math.floor(samples.length * 0.75)];
  return columns.some((column) => column.filter((value) => value < paper - 60).length >= 0.85 * column.length);
}

/** The baseline's height at x, from Tesseract's two-point baseline. */
function baselineAt(baseline) {
  const slope = baseline.x1 !== baseline.x0 ? (baseline.y1 - baseline.y0) / (baseline.x1 - baseline.x0) : 0;
  return (x) => baseline.y0 + slope * (x - baseline.x0);
}

/**
 * How far a line's box reaches above and below its baseline, measured
 * along the baseline. On a tilted scan, the upright box of a long line is
 * taller than its letters by the tilt; this takes that out.
 * @returns {{ top: number, bottom: number }} turned pixels above the baseline
 */
export function straightExtents(bbox, baseline) {
  const baseAt = baselineAt(baseline);
  const ends = [baseAt(bbox.x0), baseAt(bbox.x1)];
  return { top: Math.min(...ends) - bbox.y0, bottom: Math.max(...ends) - bbox.y1 };
}

/**
 * How far a line's ink reaches above and below its baseline, measured in
 * the picture: column by column against the sloped baseline, within the
 * line's straightened box (see straightExtents). Tesseract's boxes can be a
 * few pixels loose; this finds where the ink really stops. Table rules and
 * the neighbouring lines outside the line's band don't count.
 * @param {ImageData} pixels - the image as decoded
 * @param {ReturnType<typeof screenOrientation>} orientation
 * @param {{ x0: number, y0: number, x1: number, y1: number }} bbox - turned pixels
 * @param {{ x0: number, y0: number, x1: number, y1: number }} baseline - turned pixels
 * @returns {{ top: number, bottom: number } | null} turned pixels above the
 *   baseline (bottom is negative below it); null where there's no clear ink
 */
export function measureInk(pixels, orientation, bbox, baseline) {
  const { data, width, height } = pixels;
  const baseAt = baselineAt(baseline);
  const band = straightExtents(bbox, baseline);
  const columns = [];
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let x = Math.floor(bbox.x0); x < Math.ceil(bbox.x1); x++) {
    const column = [];
    const from = Math.max(Math.floor(bbox.y0), Math.floor(baseAt(x + 0.5) - band.top));
    const to = Math.min(Math.ceil(bbox.y1), Math.ceil(baseAt(x + 0.5) - band.bottom));
    for (let y = from; y < to; y++) {
      const [col, row] = orientation.fromTurned(x + 0.5, y + 0.5).map(Math.floor);
      if (col < 0 || row < 0 || col >= width || row >= height) continue;
      const i = (row * width + col) * 4;
      const value = data[i + 3] < 128 ? 255 : Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      histogram[value] += 1;
      count += 1;
      column.push(baseAt(x + 0.5) - (y + 0.5), value);
    }
    columns.push(column);
  }
  if (count < 16) return null;
  const paper = percentile(histogram, count, 0.5);
  const darkest = percentile(histogram, count, 0.02);
  const lightest = percentile(histogram, count, 0.98);
  const darkInk = paper - darkest >= lightest - paper;
  const contrast = darkInk ? paper - darkest : lightest - paper;
  if (contrast < 40) return null;
  // Per column, the highest and lowest ink. The extent is set by the few
  // columns with accents, dots or tails, as in the font's own extents (see
  // text/layout.js inkExtents); one lone column could be a speck of dust.
  const tops = [];
  const bottoms = [];
  for (const column of columns) {
    let top = -Infinity;
    let bottom = Infinity;
    for (let k = 0; k < column.length; k += 2) {
      if ((darkInk ? paper - column[k + 1] : column[k + 1] - paper) <= contrast / 2) continue;
      top = Math.max(top, column[k]);
      bottom = Math.min(bottom, column[k]);
    }
    if (top >= bottom) {
      tops.push(top);
      bottoms.push(bottom);
    }
  }
  if (tops.length < 3) return null;
  tops.sort((a, b) => b - a);
  bottoms.sort((a, b) => a - b);
  return { top: tops[1], bottom: bottoms[1] };
}

/**
 * Turns an OCR line (in turned-image pixels) into what the editor needs: the
 * text, a region on the page, and the box to clean in the image.
 *
 * The text's size comes from comparing the height of its ink in the image
 * with the height of the same text's ink in the font it will be drawn in
 * (`ink`, from text/layout.js inkExtents), which works for any script.
 * Tesseract's baseline is used when it agrees with that; for scripts
 * without a baseline of their own (Chinese, Japanese), the ink decides.
 * @param {{ text: string, bbox: {x0,y0,x1,y1}, baseline: {x0,y0,x1,y1} }} line
 * @param {object} draw - the image draw (see text-layout.js)
 * @param {ReturnType<typeof screenOrientation>} orientation
 * @param {{ top: number, bottom: number, left: number } | null} [ink] - em
 * @param {{ top: number, bottom: number } | null} [measured] - the line's ink
 *   above and below its baseline in the picture (measureInk); else the box
 */
export function lineFromOcr(line, draw, orientation, ink = null, measured = null) {
  const text = line.text.replace(/\s+/g, ' ').trim();
  const { bbox, baseline } = line;
  const extents = ink && ink.top > ink.bottom ? ink : guessInk(text);
  const toUser = (x, y) => pixelToUser(draw, ...orientation.fromTurned(x, y));

  // Baseline at the left and right edges of the box, in turned pixels.
  const baseAt = baselineAt(baseline);

  // Font size in turned pixels, from the height of the ink above the
  // baseline and from its full height.
  const { top: inkTop, bottom: inkBottom } = measured ?? straightExtents(bbox, baseline);
  const fromTop = Math.max(1, inkTop) / Math.max(0.05, extents.top);
  const fromFull = Math.max(1, inkTop - inkBottom) / Math.max(0.05, extents.top - extents.bottom);
  // Tesseract's baseline is reliable for scripts that have one, and the
  // height above it is the surest measure: small marks below the line
  // (Indic vowel signs, commas) are often too faint to show in a scan.
  // Chinese, Japanese and Korean have no baseline, so there the whole ink
  // decides, and so it does where the two measures are far apart.
  const noBaseline = NO_BASELINE.test(text);
  const byBaseline = !noBaseline && fromTop >= 0.75 * fromFull && fromTop <= 1.33 * fromFull;
  const sizePx = byBaseline ? fromTop : fromFull;
  const baseOffset = byBaseline ? 0 : extents.bottom * sizePx - inkBottom;
  const baseY = (x) => baseAt(x) + baseOffset;
  // The first glyph's ink starts a little after its origin.
  const originX = bbox.x0 - extents.left * sizePx;

  const start = toUser(originX, baseY(originX));
  const end = toUser(bbox.x1, baseY(bbox.x1));
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const direction = length ? [(end[0] - start[0]) / length, (end[1] - start[1]) / length] : [1, 0];

  // One turned pixel upwards, in user space.
  const above = toUser(originX, baseY(originX) - 1);
  const upLength = Math.hypot(above[0] - start[0], above[1] - start[1]) || 1;
  const up = [(above[0] - start[0]) / upLength, (above[1] - start[1]) / upLength];
  const size = sizePx * upLength;

  const padding = Math.max(2, 0.15 * (bbox.y1 - bbox.y0));
  const corners = [[bbox.x0, bbox.y0], [bbox.x1, bbox.y0], [bbox.x0, bbox.y1], [bbox.x1, bbox.y1]].map(([x, y]) => orientation.fromTurned(x, y));
  return {
    text,
    region: { origin: start, direction, up, length, size },
    ascent: extents.top,
    descent: extents.bottom,
    box: boxFromPixelPoints(draw, corners, padding),
    core: boxFromPixelPoints(draw, corners, 0),
    path: draw.path,
    // For matching the text's look: its size in turned pixels, where its
    // first glyph starts, and how long a turned pixel is on the page.
    pixelSize: sizePx,
    originX,
    pixelLength: length / Math.max(1e-6, bbox.x1 - originX),
  };
}
