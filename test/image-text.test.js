import { describe, expect, it } from 'vitest';
import {
  boxToPixels,
  eraseText,
  estimateColors,
  fillFromSurroundings,
  hasRule,
  imageAt,
  isTextImageCandidate,
  lineFromOcr,
  measureInk,
  pixelToUser,
  regionToImageBox,
  screenOrientation,
  straightExtents,
  userToPixel,
} from '../src/pdf/image-text.js';

/** An image of `width` × `height` pixels drawn over a whole letter page. */
const fullPage = (width = 1275, height = 1650) => ({ ctm: [612, 0, 0, 792, 0, 0], width, height, path: [3] });

const close = (actual, expected, digits = 6) => actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i], digits));

describe('pixel and page coordinates', () => {
  it('maps the top-left pixel corner to the top of the page', () => {
    const draw = fullPage();
    close(pixelToUser(draw, 0, 0), [0, 792]);
    close(pixelToUser(draw, 1275, 1650), [612, 0]);
    close(userToPixel(draw, 306, 396), [637.5, 825]);
  });

  it('round-trips through images drawn sideways and flipped', () => {
    for (const ctm of [[0, 300, -200, 0, 400, 100], [-150, 0, 0, -100, 500, 600], [0, -80, 120, 0, 10, 700]]) {
      const draw = { ctm, width: 64, height: 32 };
      const back = userToPixel(draw, ...pixelToUser(draw, 13.5, 7.25));
      close(back, [13.5, 7.25]);
    }
  });
});

describe('screenOrientation', () => {
  it('leaves upright images alone', () => {
    const o = screenOrientation(fullPage(), 0);
    expect(o.matrix).toEqual([1, 0, 0, 1]);
    expect([o.width, o.height]).toEqual([1275, 1650]);
    close(o.toTurned(10, 20), [10, 20]);
  });

  it('turns images on a page rotated a quarter clockwise', () => {
    const o = screenOrientation(fullPage(), 90);
    expect([o.width, o.height]).toEqual([1650, 1275]);
    // The image's top-left corner shows at the top right.
    close(o.toTurned(0, 0), [1650, 0]);
    close(o.toTurned(1275, 1650), [0, 1275]);
    close(o.fromTurned(...o.toTurned(100, 200)), [100, 200]);
  });

  it('undoes images drawn upside down', () => {
    const o = screenOrientation({ ctm: [-612, 0, 0, -792, 612, 792], width: 100, height: 50 }, 0);
    close(o.toTurned(0, 0), [100, 50]);
  });
});

describe('regionToImageBox', () => {
  it('covers the text with some margin, in fractions of the image', () => {
    const draw = fullPage(612, 792); // one pixel per point
    const region = { origin: [72, 700], direction: [1, 0], up: [0, 1], length: 100, size: 20 };
    const [left, top, right, bottom] = regionToImageBox(draw, region);
    expect(left * 612).toBeLessThan(72);
    expect(right * 612).toBeGreaterThan(172);
    expect(top * 792).toBeLessThan(792 - 700 - 0.9 * 20); // above the ascenders
    expect(bottom * 792).toBeGreaterThan(792 - 700 + 0.25 * 20); // below the descenders
  });
});

describe('candidates', () => {
  it('skips icons, skewed images and huge ones', () => {
    expect(isTextImageCandidate(fullPage())).toBe(true);
    expect(isTextImageCandidate({ ctm: [12, 0, 0, 12, 0, 0], width: 32, height: 32 })).toBe(false);
    expect(isTextImageCandidate({ ctm: [500, 100, -100, 500, 0, 0], width: 500, height: 500 })).toBe(false);
    expect(isTextImageCandidate({ ctm: [612, 0, 0, 792, 0, 0], width: 8000, height: 8000 })).toBe(false);
  });

  it('finds the topmost image under a point', () => {
    const background = fullPage();
    const logo = { ctm: [200, 0, 0, 100, 50, 650], width: 400, height: 200, path: [7] };
    expect(imageAt([background, logo], [100, 700])).toBe(logo);
    expect(imageAt([background, logo], [400, 300])).toBe(background);
    expect(imageAt([logo], [400, 300])).toBe(null);
  });
});

/** RGBA pixels of a w × h image filled with `color`. */
function image(w, h, color) {
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) pixels.set([...color, 255], i * 4);
  return pixels;
}
const paint = (pixels, w, [x0, y0, x1, y1], color) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) pixels.set([...color, 255], (y * w + x) * 4);
};
const at = (pixels, w, x, y) => Array.from(pixels.slice((y * w + x) * 4, (y * w + x) * 4 + 3));

describe('fillFromSurroundings', () => {
  it('paints text away on plain paper', () => {
    const pixels = image(60, 30, [250, 248, 240]);
    paint(pixels, 60, [15, 10, 45, 20], [20, 20, 20]); // "ink"
    fillFromSurroundings(pixels, 60, 30, [12, 8, 48, 22]);
    for (let y = 8; y < 22; y++) for (let x = 12; x < 48; x++) expect(at(pixels, 60, x, y)).toEqual([250, 248, 240]);
    expect(at(pixels, 60, 0, 0)).toEqual([250, 248, 240]);
  });

  it('follows a gradient across the box', () => {
    const w = 40;
    const pixels = image(w, 20, [0, 0, 0]);
    for (let y = 0; y < 20; y++) for (let x = 0; x < w; x++) pixels.set([x * 6, x * 6, x * 6, 255], (y * w + x) * 4);
    paint(pixels, w, [10, 5, 30, 15], [255, 0, 0]);
    fillFromSurroundings(pixels, w, 20, [10, 5, 30, 15]);
    const row = Array.from({ length: 20 }, (_, i) => at(pixels, w, 10 + i, 10)[0]);
    expect(row.every((v, i) => i === 0 || v >= row[i - 1])).toBe(true);
    expect(at(pixels, w, 20, 10)[1]).toBe(at(pixels, w, 20, 10)[0]); // no red left
  });

  it('works at the edge of the image', () => {
    const pixels = image(20, 10, [200, 200, 200]);
    paint(pixels, 20, [0, 0, 8, 4], [0, 0, 0]);
    fillFromSurroundings(pixels, 20, 10, [0, 0, 8, 4]);
    expect(at(pixels, 20, 0, 0)).toEqual([200, 200, 200]);
  });
});

/** Paper with grain: a repeatable pattern a few levels either side of 240. */
function grainyPaper(w, h) {
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = 240 + ((i * 7919) % 13) - 6;
    pixels.set([v, v, v - 4, 255], i * 4);
  }
  return pixels;
}
const lightness = (pixels, w, x, y) => at(pixels, w, x, y)[0];
const darkestIn = (pixels, w, [x0, y0, x1, y1]) => {
  let min = 255;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) min = Math.min(min, lightness(pixels, w, x, y));
  return min;
};

describe('eraseText', () => {
  // Three lines of "text" 20 px tall, 24 px apart, as in a dense paragraph:
  // the middle line's box reaches into the tails of the line above and the
  // tops of the line below.
  const w = 120;
  const h = 90;
  const ink = [25, 25, 25];
  function paragraph() {
    const pixels = grainyPaper(w, h);
    for (const top of [10, 34, 58]) {
      for (let x = 10; x < 110; x += 12) paint(pixels, w, [x, top, x + 8, top + 18], ink);
    }
    paint(pixels, w, [30, 28, 33, 34], ink); // a tail from the line above, reaching down
    paint(pixels, w, [70, 54, 73, 58], ink); // a mark on the line below, reaching up
    return pixels;
  }
  const core = [10, 34, 110, 52];
  const rect = [7, 30, 113, 56]; // the core with padding

  it('takes out the line, and only the line', () => {
    const pixels = paragraph();
    eraseText(pixels, w, h, rect, core);
    expect(darkestIn(pixels, w, core)).toBeGreaterThan(200);
    // The neighbours, including the parts inside the padded box, stay.
    expect(darkestIn(pixels, w, [30, 28, 33, 34])).toBe(25);
    expect(darkestIn(pixels, w, [70, 54, 73, 58])).toBe(25);
    expect(darkestIn(pixels, w, [10, 10, 110, 28])).toBe(25);
    expect(darkestIn(pixels, w, [10, 58, 110, 76])).toBe(25);
  });

  it('paints with the paper around it, grain and all', () => {
    const pixels = paragraph();
    eraseText(pixels, w, h, rect, core);
    const values = [];
    for (let y = core[1]; y < core[3]; y++) for (let x = core[0]; x < core[2]; x++) values.push(lightness(pixels, w, x, y));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(234);
    expect(Math.max(...values)).toBeLessThanOrEqual(246);
    expect(new Set(values).size).toBeGreaterThan(5); // not one flat colour
  });

  it('keeps rules that pass through, such as table borders and underlines', () => {
    const pixels = paragraph();
    paint(pixels, w, [5, 53, 115, 55], ink); // an underline across the box
    paint(pixels, w, [55, 0, 57, h], ink); // a column border, between two letters
    eraseText(pixels, w, h, rect, core);
    expect(darkestIn(pixels, w, [12, 53, 108, 55])).toBe(25);
    for (let y = 0; y < h; y++) expect(lightness(pixels, w, 55, y)).toBe(25);
    expect(darkestIn(pixels, w, [10, 34, 54, 52])).toBeGreaterThan(200);
    expect(darkestIn(pixels, w, [58, 34, 110, 52])).toBeGreaterThan(200);
  });

  it('erases light text on a dark background too', () => {
    const pixels = image(60, 30, [30, 40, 90]);
    paint(pixels, 60, [15, 10, 45, 20], [250, 250, 250]);
    eraseText(pixels, 60, 30, [12, 8, 48, 22], [15, 10, 45, 20]);
    for (let y = 10; y < 20; y++) for (let x = 15; x < 45; x++) expect(at(pixels, 60, x, y)).toEqual([30, 40, 90]);
  });
});

describe('measuring ink', () => {
  const upright = { fromTurned: (x, y) => [x, y] };
  // Letters from 20 px above the baseline (y = 60) to 5 below.
  function line() {
    const pixels = grainyPaper(100, 100);
    for (let x = 10; x < 90; x += 10) paint(pixels, 100, [x, 45, x + 6, 60], [20, 20, 20]); // bodies
    paint(pixels, 100, [22, 40, 26, 45], [20, 20, 20]); // an accent
    paint(pixels, 100, [52, 40, 56, 45], [20, 20, 20]);
    paint(pixels, 100, [70, 60, 74, 65], [20, 20, 20]); // a tail
    paint(pixels, 100, [72, 60, 76, 65], [20, 20, 20]);
    return { data: pixels, width: 100, height: 100 };
  }
  const baseline = { x0: 10, y0: 60, x1: 90, y1: 60 };

  it('finds where the ink stops, inside a loose box', () => {
    const measured = measureInk(line(), upright, { x0: 10, y0: 36, x1: 90, y1: 70 }, baseline);
    expect(measured.top).toBeCloseTo(19.5, 0);
    expect(measured.bottom).toBeCloseTo(-4.5, 0);
  });

  it('ignores a lone speck', () => {
    const pixels = line();
    paint(pixels.data, 100, [40, 37, 41, 38], [20, 20, 20]);
    expect(measureInk(pixels, upright, { x0: 10, y0: 36, x1: 90, y1: 70 }, baseline).top).toBeCloseTo(19.5, 0);
  });

  it('has nothing to say about blank paper', () => {
    expect(measureInk({ data: grainyPaper(100, 100), width: 100, height: 100 }, upright, { x0: 10, y0: 36, x1: 90, y1: 70 }, baseline)).toBe(null);
  });

  it('straightens the box of a tilted line', () => {
    // The baseline drops 10 px over the line; the box is 10 px taller than the letters.
    expect(straightExtents({ x0: 0, y0: 30, x1: 200, y1: 75 }, { x0: 0, y0: 60, x1: 200, y1: 70 })).toEqual({ top: 30, bottom: -5 });
    expect(straightExtents({ x0: 0, y0: 30, x1: 200, y1: 75 }, { x0: 0, y0: 70, x1: 200, y1: 60 })).toEqual({ top: 30, bottom: -5 });
  });

  it('tells a rule from the gap between words', () => {
    const pixels = { data: grainyPaper(100, 60), width: 100, height: 60 };
    paint(pixels.data, 100, [50, 0, 52, 60], [30, 30, 30]); // a column border
    paint(pixels.data, 100, [20, 18, 24, 40], [30, 30, 30]); // a letter's stem
    expect(hasRule(pixels, upright, [40, 10, 60, 50])).toBe(true);
    expect(hasRule(pixels, upright, [60, 10, 80, 50])).toBe(false);
    expect(hasRule(pixels, upright, [15, 10, 30, 50])).toBe(false);
  });
});

describe('estimateColors', () => {
  it('tells the text colour from the paper', () => {
    const pixels = image(60, 30, [250, 248, 240]);
    paint(pixels, 60, [15, 10, 45, 20], [10, 30, 120]);
    const { background, ink } = estimateColors(pixels, 60, 30, [12, 8, 48, 22]);
    expect(background).toEqual([250, 248, 240]);
    expect(ink).toEqual([10, 30, 120]);
  });
});

describe('lineFromOcr', () => {
  it('places the line on the page at its baseline, sized by its capitals', () => {
    const draw = fullPage(612, 792); // one pixel per point
    const orientation = screenOrientation(draw, 0);
    const line = lineFromOcr(
      // No descenders, so the ink ends at the baseline.
      { text: 'Total due', bbox: { x0: 100, y0: 80, x1: 300, y1: 100 }, baseline: { x0: 100, y0: 100, x1: 300, y1: 100 } },
      draw,
      orientation,
    );
    expect(line.text).toBe('Total due');
    close(line.region.origin, [100, 692]);
    close(line.region.direction, [1, 0]);
    close(line.region.up, [0, 1]);
    expect(line.region.length).toBeCloseTo(200);
    expect(line.region.size).toBeCloseTo(20 / 0.72); // 20 px from baseline to the top of "T"
    const [x0, y0, x1, y1] = boxToPixels(line.box, 612, 792);
    expect(x0).toBeLessThan(100);
    expect(y0).toBeLessThan(80);
    expect(x1).toBeGreaterThan(300);
    expect(y1).toBeGreaterThan(100);
    expect(line.path).toEqual([3]);
  });

  it('reads lowercase-only lines as larger text', () => {
    const draw = fullPage(612, 792);
    const line = lineFromOcr(
      { text: 'acorn', bbox: { x0: 10, y0: 90, x1: 80, y1: 100 }, baseline: { x0: 10, y0: 100, x1: 80, y1: 100 } },
      draw,
      screenOrientation(draw, 0),
    );
    expect(line.region.size).toBeCloseTo(10 / 0.53);
  });

  it('sizes text by its real ink, for any script', () => {
    const draw = fullPage(612, 792);
    // Hindi: vowel signs reach 0.95 em above the baseline, nothing below.
    const line = lineFromOcr(
      { text: 'हिन्दी', bbox: { x0: 100, y0: 81, x1: 200, y1: 100 }, baseline: { x0: 100, y0: 100, x1: 200, y1: 100 } },
      draw,
      screenOrientation(draw, 0),
      { top: 0.95, bottom: 0, left: 0.05 },
    );
    expect(line.region.size).toBeCloseTo(20);
    // The origin is one left side bearing before the first ink.
    close(line.region.origin, [99, 692]);
    expect(line.ascent).toBe(0.95);
  });

  it('sizes text by the ink it measured, when the box is loose', () => {
    const draw = fullPage(612, 792);
    // Tesseract's box starts 6 px above the ink; the ink is 19 px tall.
    const line = lineFromOcr(
      { text: 'हिन्दी', bbox: { x0: 100, y0: 75, x1: 200, y1: 100 }, baseline: { x0: 100, y0: 100, x1: 200, y1: 100 } },
      draw,
      screenOrientation(draw, 0),
      { top: 0.95, bottom: 0, left: 0 },
      { top: 19, bottom: 0 },
    );
    expect(line.region.size).toBeCloseTo(20);
    // The whole box is still cleaned; the text's own box is kept apart.
    expect(boxToPixels(line.core, 612, 792)).toEqual([100, 75, 200, 100]);
  });

  it('trusts the baseline when marks below the line are too faint to measure', () => {
    const draw = fullPage(612, 792);
    // The font says ink reaches 0.27 em below the baseline; the scan shows 0.1.
    const line = lineFromOcr(
      { text: 'सहायक अध्यापक', bbox: { x0: 100, y0: 82, x1: 300, y1: 102 }, baseline: { x0: 100, y0: 100, x1: 300, y1: 100 } },
      draw,
      screenOrientation(draw, 0),
      { top: 0.9, bottom: -0.27, left: 0 },
      { top: 18, bottom: -2 },
    );
    expect(line.region.size).toBeCloseTo(20);
    expect(line.region.origin[1]).toBeCloseTo(792 - 100);
  });

  it('places text from its ink when the baseline is off, as for Chinese', () => {
    const draw = fullPage(612, 792);
    // Ink from 0.88 em above to 0.12 em below the baseline; Tesseract
    // put the baseline 4 px too low.
    const line = lineFromOcr(
      { text: '发票', bbox: { x0: 100, y0: 56, x1: 150, y1: 106 }, baseline: { x0: 100, y0: 104, x1: 150, y1: 104 } },
      draw,
      screenOrientation(draw, 0),
      { top: 0.88, bottom: -0.12, left: 0 },
    );
    expect(line.region.size).toBeCloseTo(50);
    expect(line.region.origin[1]).toBeCloseTo(792 - 100);
  });
});
