import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildPdf } from '../src/pdf/export.js';
import { assignGlyphText, baseDirection, inkExtents, layoutText } from '../src/text/layout.js';
import { fontsAvailable, testFonts } from './font-helpers.js';
import { makeLabelledPdf } from './fixtures.js';
import { allObjects, textLines } from './pdf-inspect.js';

describe('baseDirection', () => {
  it('follows the first strong character', () => {
    expect(baseDirection('Hello سلام')).toBe('ltr');
    expect(baseDirection('سلام Hello')).toBe('rtl');
    expect(baseDirection('123 שלום')).toBe('rtl');
    expect(baseDirection('123')).toBe('ltr');
  });
});

describe('assignGlyphText', () => {
  const glyph = (...cps) => ({ codePoints: cps.map((c) => c.codePointAt(0)) });

  it('keeps one glyph per character as it is', () => {
    expect(assignGlyphText(['a', 'b'], [glyph('a'), glyph('b')], false)).toEqual(['a', 'b']);
  });

  it('gives a ligature the text of all its clusters', () => {
    expect(assignGlyphText(['f', 'i'], [glyph('f', 'i')], false)).toEqual(['fi']);
  });

  it('splits a reordered cluster over its glyphs in reading order', () => {
    // "कि": the vowel sign ि (U+093F) is drawn before क (U+0915).
    expect(assignGlyphText(['कि'], [glyph('ि'), glyph('क')], false)).toEqual(['क', 'ि']);
  });

  it('gives text to glyphs that move the pen, not to marks', () => {
    // A cluster reordered into a zero-width mark and its base: the base
    // carries the text, so PDF.js keeps the rest of the line in place.
    const mark = { ...glyph('ं'), advance: 0 };
    const base = { ...glyph('म'), advance: 500 };
    expect(assignGlyphText(['मं'], [mark, base], false)).toEqual(['\u200b', 'मं']);
  });

  it('never leaves a glyph with only a vowel sign when it can be avoided', () => {
    // "हि" + "न्दी": the first cluster is reordered, the second becomes a ligature and a mark.
    const texts = assignGlyphText(['हि', 'न्दी'], [glyph('ि'), glyph('ह'), glyph('न', '्'), glyph('द'), glyph('ी')], false);
    expect(texts.join('')).toBe('हिन्दी');
    expect(texts).toEqual(['ह', 'ि', 'न्', 'द', 'ी']);
  });

  it('stores right-to-left text reversed, as readers reverse it back', () => {
    expect(assignGlyphText(['ab'], [glyph('a', 'b')], true)).toEqual(['ba']);
  });
});

describe.runIf(fontsAvailable)('layoutText', () => {
  const fonts = testFonts();

  it('splits lines into runs by font, measured in em', async () => {
    const layout = await layoutText('Total: 1,250 रुपये', 'Helvetica', fonts);
    const [line] = layout.lines;
    expect(line.runs.map((r) => r.face.kind)).toEqual(['standard', 'embedded']);
    expect(line.runs[0].face.standard).toBe('Helvetica');
    expect(line.runs[1].face.file).toBe('NotoSansDevanagari-Regular.ttf');
    // "Total: 1,250 " in Helvetica: T o t a l : space 1 , 2 5 0 space
    const helvetica = [611, 556, 278, 556, 222, 278, 278, 556, 278, 556, 556, 556, 278].reduce((a, b) => a + b) / 1000;
    expect(line.runs[0].width).toBeCloseTo(helvetica, 6);
    expect(line.width).toBeGreaterThan(helvetica);
    expect(layout.replaced).toBe(0);
  });

  it('keeps the spaces between words of one script in its font, as wide as on screen', async () => {
    const layout = await layoutText('मूल पाठ', 'Helvetica', fonts);
    const [run] = layout.lines[0].runs;
    expect(layout.lines[0].runs).toHaveLength(1);
    expect(run.face.file).toBe('NotoSansDevanagari-Regular.ttf');
    const space = run.glyphs.find((g) => g.unicode === ' ');
    expect(space.advance).toBeCloseTo(0.278, 6); // Helvetica's space, as the screen shows it
  });

  it('orders right-to-left runs for display', async () => {
    const layout = await layoutText('مرحبا 123 world', 'Helvetica', fonts);
    expect(layout.direction).toBe('rtl');
    const runs = layout.lines[0].runs;
    // Displayed left to right: "world", then the number, then the Arabic word.
    expect(runs.at(-1).face.file).toBe('NotoSansArabic-Regular.ttf');
    expect(runs.at(-1).rtl).toBe(true);
    expect(runs[0].face.kind).toBe('standard');
  });

  it('counts characters no font has', async () => {
    const layout = await layoutText('ok 😀', 'Helvetica', fonts);
    expect(layout.replaced).toBe(1);
  });

  it('measures how far text reaches above and below the baseline', async () => {
    const latin = await inkExtents('Hx', 'Helvetica', fonts);
    expect(latin.top).toBeCloseTo(0.688, 2); // cap height of Arimo
    expect(latin.bottom).toBeCloseTo(0, 1);
    const hindi = await inkExtents('हिन्दी', 'Helvetica', fonts);
    expect(hindi.top).toBeGreaterThan(0.75); // the vowel signs reach above the headline
    expect(hindi.bottom).toBeLessThan(0.05);
  });
});

describe.runIf(fontsAvailable)('buildPdf with text in any script', () => {
  const fonts = testFonts();
  const text = (props) => ({ id: 't', type: 'text', x: 72, y: 700, rotation: 0, fontSize: 20, color: '#000000', font: 'Helvetica', ...props });

  async function exportText(annotations) {
    const sources = new Map([['a', { id: 'a', name: 'a.pdf', pdflibDoc: await PDFDocument.load(await makeLabelledPdf({ pages: 1 })) }]]);
    const { bytes, replacedCharacters } = await buildPdf({ pages: [{ sourceId: 'a', sourceIndex: 0, rotation: 0, annotations }], sources, fonts });
    const lines = (await textLines(bytes)).filter((l) => !/Page 1/.test(l.text));
    return { bytes, replacedCharacters, lines };
  }

  // PDF.js gives right-to-left words in display order.
  const words = (text) => text.split(/\s+/).filter(Boolean).sort();

  const samples = {
    Hindi: 'हिन्दी में चालान: कुल देय राशि',
    Bengali: 'বাংলা চালান',
    Tamil: 'தமிழ் விலைப்பட்டியல்',
    Telugu: 'తెలుగు ఇన్వాయిస్',
    Gujarati: 'ગુજરાતી ઇન્વૉઇસ',
    Punjabi: 'ਪੰਜਾਬੀ ਚਲਾਨ',
    Russian: 'Счёт на оплату',
    Greek: 'Τιμολόγιο',
    Vietnamese: 'Hóa đơn tiếng Việt',
    Chinese: '发票编号',
    Japanese: '請求書のテスト',
    Korean: '청구서 번호',
    Thai: 'ใบแจ้งหนี้',
  };

  for (const [language, words] of Object.entries(samples)) {
    it(`writes ${language} that reads back as the same words`, async () => {
      const { lines, replacedCharacters } = await exportText([text({ text: words })]);
      expect(replacedCharacters).toBe(0);
      expect(lines.map((l) => l.text)).toEqual([words.normalize('NFC')]);
    });
  }

  for (const [language, sentence] of [['Arabic', 'فاتورة رقم ١٢ للعميل'], ['Urdu', 'کل رقم ادا کریں'], ['Hebrew', 'חשבונית מספר 12']]) {
    it(`writes ${language}, every word intact`, async () => {
      const { lines, replacedCharacters } = await exportText([text({ text: sentence })]);
      expect(replacedCharacters).toBe(0);
      expect(lines).toHaveLength(1);
      expect(words(lines[0].text)).toEqual(words(sentence));
    });
  }

  it('writes a line of one script as one piece of text', async () => {
    const { lines } = await exportText([text({ text: 'مرحبا بالعالم' }), text({ id: 'h', y: 600, text: 'नमस्ते दुनिया' })]);
    expect(lines.map((l) => l.items.length)).toEqual([1, 1]);
    expect(lines.map((l) => l.text)).toEqual(['مرحبا بالعالم', 'नमस्ते दुनिया']);
  });

  it('mixes scripts in one line and keeps the Latin part in the standard font', async () => {
    const { bytes, lines } = await exportText([text({ text: 'Total कुल: 1,250' })]);
    expect(lines.map((l) => l.text)).toEqual(['Total कुल: 1,250']);
    const { objects } = await allObjects(bytes);
    const baseFonts = objects
      .map(([, obj]) => obj?.dict ?? obj)
      .filter((obj) => obj?.get?.(PDFName.of('Type')) === PDFName.of('Font'))
      .map((obj) => obj.get(PDFName.of('BaseFont'))?.decodeText());
    expect(baseFonts).toContain('Helvetica');
    expect(baseFonts.some((name) => /\+NotoSansDevanagari-Regular$/.test(name))).toBe(true);
  });

  it('starts every line where the box says and keeps the baseline', async () => {
    const { lines } = await exportText([text({ text: 'कुल\nदूसरी पंक्ति' })]);
    expect(lines.map((l) => l.text)).toEqual(['कुल', 'दूसरी पंक्ति']);
    expect(lines[0].left).toBeCloseTo(72, 1);
    expect(lines[1].left).toBeCloseTo(72, 1);
    expect(lines[0].y - lines[1].y).toBeCloseTo(24, 1); // 1.2 × 20 pt
  });

  it('aligns right-to-left lines to the right of the box', async () => {
    const { lines } = await exportText([text({ text: 'مرحبا بكم\nشكرا' })]);
    expect(lines).toHaveLength(2);
    expect(lines[0].right).toBeCloseTo(lines[1].right, 0);
    expect(lines[0].left).toBeCloseTo(72, 0);
    expect(lines[1].left).toBeGreaterThan(80);
  });

  it('embeds only the glyphs it uses', async () => {
    const { bytes } = await exportText([text({ text: '中文' })]);
    // Noto Sans SC is 10 MB; two characters need a few kilobytes.
    expect(bytes.length).toBeLessThan(80_000);
  });

  it('replaces only characters no font has', async () => {
    const { lines, replacedCharacters } = await exportText([text({ text: 'ok ✓ 😀' })]);
    expect(replacedCharacters).toBe(1);
    expect(lines.map((l) => l.text)).toEqual(['ok ✓ ?']);
  });
});
