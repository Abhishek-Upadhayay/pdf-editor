import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GlobalFonts, createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { compareWord, inkOf, matchStyles } from '../src/ocr/font-match.js';

const font = (file) => fileURLToPath(new URL(`../public/fonts/${file}`, import.meta.url));
const available = existsSync(font('Tinos-Bold.ttf')) && existsSync(font('NotoSansDevanagari-Bold.ttf'));

// The editor's fonts, as the browser has them. @napi-rs/canvas doesn't pick
// a face by weight, so each style has a name of its own.
const BASE = { sans: 'Arimo', serif: 'Tinos', mono: 'Cousine' };
const suffix = ({ bold, italic }) => (bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular');
if (available) {
  for (const base of Object.values(BASE)) {
    for (const style of ['Regular', 'Bold', 'Italic', 'BoldItalic']) GlobalFonts.registerFromPath(font(`${base}-${style}.ttf`), `Match ${base} ${style}`);
  }
  GlobalFonts.registerFromPath(font('NotoSansDevanagari-Regular.ttf'), 'Match Deva Regular');
  GlobalFonts.registerFromPath(font('NotoSansDevanagari-Bold.ttf'), 'Match Deva Bold');
}
const css = (style, size) => `${size}px "Match ${BASE[style.family]} ${suffix(style)}", "Match Deva ${style.bold ? 'Bold' : 'Regular'}"`;

/** The renderer the browser has (ui/font-render.js), on @napi-rs/canvas. */
async function render(text, style, size) {
  const probe = createCanvas(1, 1).getContext('2d');
  probe.font = css(style, size);
  const m = probe.measureText(text);
  const pad = Math.ceil(size * 0.2) + 2;
  const width = Math.ceil(m.actualBoundingBoxLeft + m.actualBoundingBoxRight) + 2 * pad;
  const height = Math.ceil(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) + 2 * pad;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#000';
  context.font = css(style, size);
  context.fillText(text, pad + m.actualBoundingBoxLeft, pad + m.actualBoundingBoxAscent);
  const { data } = context.getImageData(0, 0, width, height);
  const ink = new Float32Array(width * height);
  for (let i = 0; i < ink.length; i++) ink[i] = (255 - data[i * 4]) / 255;
  return { data: ink, width, height };
}

/**
 * A scanned line: words in a style, slightly blurred, with grain. Returns
 * the image and where each word is, as OCR would report them.
 */
function scanLine(words, style, { size = 34, gap = 0.28, stretch = 1 } = {}) {
  const width = 1600;
  const height = Math.round(size * 2.4);
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#f8f7f2';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#1b1b1b';
  context.font = css(style, size);
  const baseline = Math.round(size * 1.5);
  let x = 30;
  const boxes = [];
  for (const word of words) {
    const m = context.measureText(word);
    context.save();
    context.translate(x, baseline);
    context.scale(stretch, 1);
    context.fillText(word, 0, 0);
    context.restore();
    boxes.push({
      text: word,
      bbox: { x0: x - m.actualBoundingBoxLeft * stretch, y0: baseline - m.actualBoundingBoxAscent, x1: x + m.actualBoundingBoxRight * stretch, y1: baseline + m.actualBoundingBoxDescent },
    });
    x += (m.width + gap * size) * stretch;
  }
  // Soft focus and grain, as a phone scan has.
  const soft = createCanvas(width, height);
  const softContext = soft.getContext('2d');
  softContext.filter = 'blur(0.7px)';
  softContext.drawImage(canvas, 0, 0);
  const image = softContext.getImageData(0, 0, width, height);
  let seed = 7;
  for (let i = 0; i < image.data.length; i += 4) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const n = ((seed / 0x7fffffff) - 0.5) * 18;
    for (let c = 0; c < 3; c++) image.data[i + c] = Math.max(0, Math.min(255, image.data[i + c] + n));
  }
  const bbox = { x0: boxes[0].bbox.x0, y0: Math.min(...boxes.map((b) => b.bbox.y0)), x1: boxes.at(-1).bbox.x1, y1: Math.max(...boxes.map((b) => b.bbox.y1)) };
  return { pixels: { data: image.data, width, height }, line: { text: words.join(' '), size, words: boxes, bbox } };
}

const upright = { fromTurned: (x, y) => [x, y] };
const ENGLISH = ['Education', 'Department', 'Lucknow', 'Uttar', 'Pradesh', 'Government'];
const HINDI = ['शिक्षा', 'निदेशक', 'उत्तर', 'प्रदेश', 'शासन'];

async function styleOf(words, style, options) {
  const { pixels, line } = scanLine(words, style, options);
  const [result] = await matchStyles({ pixels, orientation: upright, lines: [line], render });
  return result;
}

describe.runIf(available)('matching the style of text in a picture', () => {
  it('tells sans, serif and monospaced print apart', async () => {
    for (const family of ['sans', 'serif', 'mono']) {
      const { style } = await styleOf(ENGLISH, { family, bold: false, italic: false });
      expect(style).toEqual({ family, bold: false, italic: false });
    }
  });

  it('sees bold and italic', async () => {
    expect((await styleOf(ENGLISH, { family: 'serif', bold: true, italic: false })).style).toEqual({ family: 'serif', bold: true, italic: false });
    expect((await styleOf(ENGLISH, { family: 'sans', bold: false, italic: true })).style).toEqual({ family: 'sans', bold: false, italic: true });
  });

  it('sees bold Hindi', async () => {
    expect((await styleOf(HINDI, { family: 'sans', bold: true, italic: false })).style.bold).toBe(true);
    expect((await styleOf(HINDI, { family: 'sans', bold: false, italic: false })).style.bold).toBe(false);
  });

  it('measures how much wider or narrower the print is than the font', async () => {
    expect((await styleOf(ENGLISH, { family: 'sans', bold: false, italic: false })).scaleX).toBe(1);
    expect((await styleOf(ENGLISH, { family: 'sans', bold: false, italic: false }, { stretch: 1.1 })).scaleX).toBeCloseTo(1.1, 1);
    expect((await styleOf(HINDI, { family: 'sans', bold: false, italic: false }, { stretch: 0.92 })).scaleX).toBeCloseTo(0.92, 1);
  });

  it('knows justified lines by their wide word gaps', async () => {
    const normal = await styleOf(ENGLISH, { family: 'serif', bold: false, italic: false });
    expect(normal.fitWidth).toBe(null);
    const { pixels, line } = scanLine(ENGLISH, { family: 'serif', bold: false, italic: false }, { gap: 0.9 });
    const [justified] = await matchStyles({ pixels, orientation: upright, lines: [line], render });
    expect(justified.fitWidth).toBeCloseTo(line.bbox.x1 - line.bbox.x0, 0);
  });

  it('keeps the gaps of lines that are not justified', async () => {
    // Arimo's space is 0.278 em: these gaps are 0.08 em wider.
    const spaced = await styleOf(ENGLISH, { family: 'sans', bold: false, italic: false }, { gap: 0.358 });
    expect(spaced.fitWidth).toBe(null);
    expect(spaced.wordSpacing).toBeGreaterThan(0.05);
    expect(spaced.wordSpacing).toBeLessThan(0.11);
    const plain = await styleOf(ENGLISH, { family: 'sans', bold: false, italic: false }, { gap: 0.278 });
    expect(Math.abs(plain.wordSpacing)).toBeLessThan(0.03);
  });

  it('knows justified lines that are hardly spread by where they end', async () => {
    // The same words in another order are as long: spread 0.05 em more than
    // Arimo's spaces, all four end at the same place.
    const words = ['teachers', 'posts', 'vacant', 'applications', 'junior', 'schools', 'district', 'office'];
    const order = (shift) => [...words.slice(shift), ...words.slice(0, shift)].join(' ');
    const style = { family: 'sans', bold: false, italic: false };
    const { pixels, lines } = scanColumn(
      [...[0, 3, 5, 6].map((shift) => ({ text: order(shift), gap: 0.328 })), { text: 'the schools.', gap: 0.278 }],
      style,
      { skew: 3 },
    );
    const results = await matchStyles({ pixels, orientation: upright, lines, render });
    for (const result of results.slice(0, 4)) expect(result.fitWidth).not.toBe(null);
    expect(results[4].fitWidth).toBe(null);
  });

  it('leaves lines of a ragged column as they are', async () => {
    const style = { family: 'sans', bold: false, italic: false };
    const { pixels, lines } = scanColumn([
      'Applications for the vacant posts of teachers',
      'in the junior high schools are to be sent',
      'by the managers to the district office for',
      'checks before the selection of the teachers',
      'begins in the schools.',
    ].map((text) => ({ text, gap: 0.278 })), style, { skew: 0.4 });
    const results = await matchStyles({ pixels, orientation: upright, lines, render });
    for (const result of results) {
      expect(result.fitWidth).toBe(null);
      expect(Math.abs(result.wordSpacing)).toBeLessThan(0.04);
    }
  });
});

/**
 * A column of lines in a style, words `gap` em apart, turned by `skew`
 * degrees as a scan often is. Words are where OCR would find them: their
 * ink boxes, square to the picture.
 */
function scanColumn(specs, style, { size = 30, left = 40, skew = 0 } = {}) {
  const lineHeight = Math.round(size * 1.6);
  const probe = createCanvas(1, 1).getContext('2d');
  probe.font = css(style, size);
  const width = Math.ceil(Math.max(...specs.map(({ text, gap }) => probe.measureText(text).width + gap * size * text.split(' ').length))) + 2 * left;
  const height = lineHeight * (specs.length + 1);
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#f8f7f2';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#1b1b1b';
  context.font = css(style, size);
  const turn = (skew * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const place = (x, y) => [x * cos - y * sin, x * sin + y * cos];
  const boxOf = (points) => ({
    x0: Math.min(...points.map((p) => p[0])),
    y0: Math.min(...points.map((p) => p[1])),
    x1: Math.max(...points.map((p) => p[0])),
    y1: Math.max(...points.map((p) => p[1])),
  });
  context.setTransform(cos, sin, -sin, cos, 0, 0);
  const lines = specs.map(({ text, gap }, index) => {
    const baseline = lineHeight * (index + 1);
    let x = left;
    const words = text.split(' ').map((word) => {
      const m = context.measureText(word);
      context.fillText(word, x, baseline);
      const [x0, x1] = [x - m.actualBoundingBoxLeft, x + m.actualBoundingBoxRight];
      const [y0, y1] = [baseline - m.actualBoundingBoxAscent, baseline + m.actualBoundingBoxDescent];
      x += m.width + gap * size;
      return { text: word, bbox: boxOf([[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([px, py]) => place(px, py))) };
    });
    const [bx0, by0] = place(left, baseline);
    const [bx1, by1] = place(x, baseline);
    return {
      text,
      size,
      words,
      baseline: { x0: bx0, y0: by0, x1: bx1, y1: by1 },
      bbox: boxOf(words.flatMap((w) => [[w.bbox.x0, w.bbox.y0], [w.bbox.x1, w.bbox.y1]])),
    };
  });
  const image = context.getImageData(0, 0, width, height);
  return { pixels: { data: image.data, width, height }, lines };
}

describe('comparing a word with a drawing of it', () => {
  const square = (weight) => {
    const data = new Float32Array(20 * 20);
    for (let y = 4; y < 16; y++) for (let x = 4; x < 16; x++) if (x < 4 + weight || x >= 16 - weight || y < 4 + weight || y >= 16 - weight) data[y * 20 + x] = 1;
    return { data, width: 20, height: 20 };
  };

  it('scores the same shape and weight highest', () => {
    const same = compareWord(square(2), square(2));
    const heavier = compareWord(square(2), square(4));
    expect(same.shape).toBeCloseTo(1, 5);
    expect(same.mass).toBeCloseTo(1, 5);
    expect(heavier.score).toBeLessThan(same.score);
    expect(heavier.mass).toBeLessThan(1);
  });

  it('reads ink from a picture, whatever its paper and ink colors', () => {
    const pixels = { data: new Uint8ClampedArray(30 * 10 * 4).fill(200), width: 30, height: 10 };
    for (let x = 10; x < 20; x++) pixels.data.set([60, 60, 60, 255], (5 * 30 + x) * 4);
    for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255;
    const ink = inkOf(pixels, upright, { x0: 5, y0: 2, x1: 25, y1: 8 });
    const at = (x, y) => ink.data[(y - 0) * ink.width + (x - 0)];
    expect(Math.max(...ink.data)).toBeCloseTo(1, 5);
    expect(Math.min(...ink.data)).toBe(0);
    expect(at(0, 0)).toBe(0);
  });
});
