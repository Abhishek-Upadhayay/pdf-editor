import { describe, expect, it } from 'vitest';
import {
  boxToPixels,
  estimateColors,
  fillFromSurroundings,
  imageAt,
  isTextImageCandidate,
  lineFromOcr,
  pixelToUser,
  regionToImageBox,
  screenOrientation,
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
