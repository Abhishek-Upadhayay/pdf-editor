import { describe, expect, it } from 'vitest';
import { isVerticalLine, linesOf, ocrScale, readingScore, splitLine, turnFromDetection } from '../src/ocr/results.js';

/** A Tesseract word: text, box, confidence; symbols optional. */
const word = (text, x0, x1, { confidence = 95, y0 = 100, y1 = 140, symbols } = {}) => ({
  text,
  confidence,
  bbox: { x0, y0, x1, y1 },
  ...(symbols ? { symbols } : {}),
});
const line = (words) => ({
  text: words.map((w) => w.text).join(' '),
  confidence: 90,
  bbox: { x0: words[0].bbox.x0, y0: 95, x1: words.at(-1).bbox.x1, y1: 145 },
  baseline: { x0: words[0].bbox.x0, y0: 135, x1: words.at(-1).bbox.x1, y1: 135 },
  words,
});

describe('splitLine', () => {
  it('keeps a line of a paragraph whole, even when justified', () => {
    // Words 40 px tall with gaps up to 1.2 times that.
    const pieces = splitLine(line([word('कृपया', 0, 100), word('उपर्युक्त', 120, 260), word('विषयक', 308, 400)]));
    expect(pieces).toHaveLength(1);
    expect(pieces[0].text).toBe('कृपया उपर्युक्त विषयक');
    expect(pieces[0].bbox).toEqual({ x0: 0, y0: 100, x1: 400, y1: 140 });
  });

  it('splits a table row into its cells at wide gaps', () => {
    const row = line([
      word('4', 0, 20),
      word('सहायक', 200, 340),
      word('अध्यापक', 352, 520),
      word('गणित/विज्ञान', 650, 860, { confidence: 80 }),
    ]);
    const pieces = splitLine(row);
    expect(pieces.map((p) => p.text)).toEqual(['4', 'सहायक अध्यापक', 'गणित/विज्ञान']);
    expect(pieces[1].bbox).toEqual({ x0: 200, y0: 100, x1: 520, y1: 140 });
    expect(pieces[2].confidence).toBe(80);
    // Every piece keeps the line's baseline.
    expect(pieces.every((p) => p.baseline === row.baseline)).toBe(true);
  });

  it('weighs confidence by length', () => {
    const [piece] = splitLine(line([word('सहायक', 0, 140, { confidence: 90 }), word('क', 150, 180, { confidence: 30 })]));
    expect(piece.confidence).toBeCloseTo((90 * 5 + 30) / 6);
  });

  it('splits at rules read as "|", and leaves them out', () => {
    const pieces = splitLine(line([word('पद', 0, 60), word('|', 80, 90), word('विषय', 100, 180)]));
    expect(pieces.map((p) => p.text)).toEqual(['पद', 'विषय']);
  });

  it('takes a rule glued to a word off the word and its box', () => {
    const glued = word('|पद', 20, 100, {
      symbols: [
        { text: '|', bbox: { x0: 20, y0: 100, x1: 30, y1: 140 } },
        { text: 'प', bbox: { x0: 34, y0: 110, x1: 70, y1: 140 } },
        { text: 'द', bbox: { x0: 70, y0: 110, x1: 100, y1: 140 } },
      ],
    });
    const pieces = splitLine(line([word('1', 0, 10), glued]));
    expect(pieces.map((p) => p.text)).toEqual(['1', 'पद']);
    expect(pieces[1].bbox.x0).toBe(30);
  });

  it('drops dots with no width that Tesseract adds next to a rule', () => {
    const symbols = [...'विज्ञान'].map((text, i) => ({ text, bbox: { x0: 10 * i, y0: 100, x1: 10 * i + 10, y1: 140 } }));
    for (let i = 0; i < 3; i++) symbols.push({ text: '.', bbox: { x0: 70, y0: 138, x1: 71, y1: 139 } });
    const [piece] = splitLine(line([word('विज्ञान...', 0, 71, { symbols })]));
    expect(piece.text).toBe('विज्ञान');
  });

  it('splits where the picture has a rule, however it was read', () => {
    const ruleAt = (x0, x1) => x0 <= 400 && x1 >= 400; // a column border at x = 400
    const words = [word('अनिवार्य', 0, 150), word('.', 395, 405, { confidence: 40 }), word('योग्यता', 420, 560)];
    expect(splitLine(line(words), { ruleAt }).map((p) => p.text)).toEqual(['अनिवार्य', 'योग्यता']);
    const close = [word('सामाजिक', 0, 180), word('विज्ञान', 420, 560)];
    expect(splitLine(line(close), { gap: 10, ruleAt }).map((p) => p.text)).toEqual(['सामाजिक', 'विज्ञान']);
  });

  it('returns nothing for a line of rules', () => {
    expect(splitLine(line([word('|', 0, 10), word('|', 300, 310)]))).toEqual([]);
  });
});

describe('vertical lines and scores', () => {
  const result = (lines) => ({ blocks: [{ paragraphs: [{ lines }] }] });

  it('spots text Tesseract read running down the image', () => {
    expect(isVerticalLine({ text: 'सहायक अध्यापक', bbox: { x0: 0, y0: 0, x1: 40, y1: 300 } })).toBe(true);
    expect(isVerticalLine({ text: 'सहायक अध्यापक', bbox: { x0: 0, y0: 0, x1: 300, y1: 40 } })).toBe(false);
    expect(isVerticalLine({ text: '1', bbox: { x0: 0, y0: 0, x1: 10, y1: 40 } })).toBe(false);
  });

  it('scores only what reads left to right', () => {
    const across = line([word('सहायक', 0, 140, { confidence: 90 })]);
    const down = { text: 'अध्यापक', bbox: { x0: 0, y0: 0, x1: 40, y1: 300 }, words: [word('अध्यापक', 0, 40, { confidence: 90, y1: 300 })] };
    expect(readingScore(result([across, down]))).toBeCloseTo(0.9 * 5);
    expect(linesOf(result([across, down]))).toHaveLength(2);
    expect(linesOf(null)).toEqual([]);
  });
});

describe('ocrScale', () => {
  const a4 = (dpi) => ({ width: Math.round(8.27 * dpi), height: Math.round(11.69 * dpi) });

  it('enlarges scans below 300 dpi', () => {
    expect(ocrScale(a4(150), 150)).toBeCloseTo(2);
    expect(ocrScale(a4(200), 200)).toBeCloseTo(1.5);
    expect(ocrScale(a4(300), 300)).toBe(1);
  });

  it('reduces very large images', () => {
    const scale = ocrScale(a4(600), 600);
    expect(Math.round(a4(600).height * scale)).toBe(4000);
  });

  it('enlarges small images, such as screenshots', () => {
    expect(ocrScale({ width: 800, height: 300 }, 0)).toBe(2);
  });

  it('applies a further factor for a second look', () => {
    expect(ocrScale(a4(300), 300, 2)).toBeCloseTo(5000 / a4(300).height);
    expect(ocrScale(a4(150), 150, 0.5)).toBeCloseTo(1);
  });
});

describe('turnFromDetection', () => {
  it('turns images whose text runs sideways or upside down', () => {
    expect(turnFromDetection({ orientation_degrees: 270, orientation_confidence: 1.5 })).toBe(270);
    expect(turnFromDetection({ orientation_degrees: 180, orientation_confidence: 4 })).toBe(180);
  });

  it('leaves images alone when unsure, or upright', () => {
    expect(turnFromDetection({ orientation_degrees: 90, orientation_confidence: 0.2 })).toBe(0);
    expect(turnFromDetection({ orientation_degrees: 0, orientation_confidence: 9 })).toBe(0);
    expect(turnFromDetection(null)).toBe(0);
    expect(turnFromDetection({ orientation_degrees: null })).toBe(0);
  });
});
