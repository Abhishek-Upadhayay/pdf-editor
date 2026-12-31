import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { closestStandardFont, inspectTextRegion } from '../src/pdf/edit-text.js';
import { fontInfo, standardFontForName } from '../src/pdf/font-info.js';
import { glyphsInRegion, layoutPageText, regionCoverage, regionFromTextItem } from '../src/pdf/text-layout.js';
import { makeMixedPdf } from './fixtures.js';
import { textItems } from './pdf-inspect.js';
import { makeContentPdf, makeFormPdf } from './text-fixtures.js';
import { Font as StandardFontMetrics } from '@pdf-lib/standard-fonts';

const timesBold = { widthOfTextAtSize: (ch, size) => (StandardFontMetrics.load('Times-Bold').getWidthOfGlyph(ch === ' ' ? 'space' : ch) * size) / 1000 };

/** Lays out page `index` and reads the same page's text items with PDF.js. */
async function both(bytes, index = 0) {
  const doc = await PDFDocument.load(bytes);
  const layout = layoutPageText(doc.getPage(index));
  const items = (await textItems(bytes))[index];
  return { doc, layout, items };
}

/** The glyphs of one PDF.js item, found through its region. */
function glyphsOf(layout, item) {
  return glyphsInRegion(layout.glyphs, regionFromTextItem(item));
}

const close = (actual, expected, digits = 2) => {
  expect(actual[0]).toBeCloseTo(expected[0], digits);
  expect(actual[1]).toBeCloseTo(expected[1], digits);
};

describe('layoutPageText', () => {
  it('places each line where PDF.js does', async () => {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    const times = await doc.embedFont(StandardFonts.TimesRoman);
    const page = doc.addPage([612, 792]);
    page.drawText('Hello world', { x: 72, y: 700, size: 12, font: helvetica });
    page.drawText('Second line', { x: 100, y: 650, size: 20, font: times });
    page.drawText('Turned', { x: 300, y: 300, size: 10, font: times, rotate: degrees(90) });
    const { layout, items } = await both(await doc.save());

    expect(layout.problems).toEqual([]);
    expect(items.map((i) => i.str)).toEqual(['Hello world', 'Second line', 'Turned']);
    for (const item of items) {
      const glyphs = glyphsOf(layout, item);
      expect(glyphs).toHaveLength(item.str.length);
      close(glyphs[0].origin, item.transform.slice(4));
      expect(glyphs[0].size).toBeCloseTo(Math.hypot(item.transform[2], item.transform[3]));
    }
    // Widths come from the font metrics, without kerning (pdf-lib's
    // widthOfTextAtSize() kerns, but drawText() doesn't).
    for (const item of items) {
      const glyphs = glyphsOf(layout, item);
      const advance = glyphs.reduce((sum, g) => sum + Math.hypot(...g.advance), 0);
      expect(advance).toBeCloseTo(item.width, 3);
    }
    // Rotated text reads up the page.
    const turned = glyphsOf(layout, items[2]);
    close(turned[1].origin, [300, 300 + times.widthOfTextAtSize('T', 10)]);
  });

  it('follows TJ offsets, spacing, scaling, rise and the CTM', async () => {
    const content = [
      'q 2 0 0 2 10 20 cm',
      'BT /F1 10 Tf 30 300 Td [(A) -1000 (B)] TJ ET',
      'BT /F1 10 Tf 2 Tc 30 250 Td (AB) Tj ET',
      'BT /F1 10 Tf 0 Tc 5 Tw 30 200 Td (A B) Tj ET',
      'BT /F1 10 Tf 0 Tw 50 Tz 30 150 Td (AB) Tj ET',
      'BT /F1 10 Tf 100 Tz 3 Ts 30 100 Td (A) Tj ET',
      'Q',
    ].join('\n');
    const { layout } = await both(await makeContentPdf({ content }));
    const A = 667 / 100; // width of "A" at 10 pt, in text space
    const rows = (y) => layout.glyphs.filter((g) => Math.abs(g.origin[1] - y) < 8).map((g) => g.origin);

    // Everything is doubled by the CTM and moved by (10, 20).
    close(rows(620)[1], [10 + 2 * (30 + A + 10), 620]); // TJ -1000 moves one em
    close(rows(520)[1], [10 + 2 * (30 + A + 2), 520]); // Tc after every glyph
    close(rows(420)[2], [10 + 2 * (30 + A + 2.78 + 5), 420]); // Tw after the space
    close(rows(320)[1], [10 + 2 * (30 + A * 0.5), 320]); // Tz 50 halves advances
    close(layout.glyphs.at(-1).origin, [70, 220 + 6]); // Ts raises the baseline
    expect(layout.glyphs.at(-1).size).toBeCloseTo(20);
  });

  it('handles TD, T* and the quote operators', async () => {
    const content = "BT /F1 12 Tf 72 700 Td (one) Tj 0 -20 TD (two) Tj T* (three) Tj (four) ' 3 1 (five) \" ET";
    const { layout, items } = await both(await makeContentPdf({ content }));
    expect(items.map((i) => i.str)).toEqual(['one', 'two', 'three', 'four', 'five']);
    for (const item of items) close(glyphsOf(layout, item)[0].origin, item.transform.slice(4));
  });

  it('measures composite fonts with two-byte codes', async () => {
    const pdf = await makeContentPdf({
      fonts: { F1: 'ttf' },
      content: ({ hex }) => `BT /F1 18 Tf 72 600 Td ${hex('F1', 'Unicode café')} Tj ET`,
    });
    const { doc, layout, items } = await both(pdf);
    expect(items[0].str).toBe('Unicode café');
    const glyphs = glyphsOf(layout, items[0]);
    expect(glyphs).toHaveLength(12);
    expect(glyphs.every((g) => g.end - g.start === 2)).toBe(true);
    expect(glyphs[0].font.kind).toBe('type0');
    const last = glyphs.at(-1);
    expect(last.origin[0] + last.advance[0] - 72).toBeCloseTo(items[0].width, 1);
    expect(doc.getPage(0)).toBeTruthy();
  });

  it('finds text inside form XObjects, once per use', async () => {
    const { layout, items } = await both(await makeFormPdf());
    const heads = items.filter((i) => i.str === 'ACME Letterhead');
    expect(heads).toHaveLength(2);
    for (const item of heads) {
      const glyphs = glyphsOf(layout, item);
      expect(glyphs).toHaveLength(15);
      close(glyphs[0].origin, item.transform.slice(4));
      expect(glyphs[0].context.parent).not.toBeNull();
    }
  });

  it('tracks the fill color of text', async () => {
    const content = 'BT /F1 12 Tf 1 0 0 rg 72 700 Td (red) Tj 0.5 g 0 -20 Td (gray) Tj 0 0 0 1 k 0 -20 Td (black) Tj ET';
    const { layout } = await both(await makeContentPdf({ content }));
    const colors = [...new Set(layout.glyphs.map((g) => g.color.map((c) => +c.toFixed(2)).join(',')))];
    expect(colors).toEqual(['1,0,0', '0.5,0.5,0.5', '0,0,0']);
  });

  it('reports content it cannot read instead of guessing', async () => {
    const pdf = await makeContentPdf({ content: 'BT /F1 12 Tf 72 700 Td (broken Tj ET' });
    const { layout } = await both(pdf);
    expect(layout.glyphs).toEqual([]);
    expect(layout.problems[0]).toMatch(/Unterminated string/);
  });
});

describe('regions', () => {
  it('picks only the clicked item, not its neighbours', async () => {
    const content = 'BT /F1 12 Tf 72 700 Td (Name:) Tj 60 0 Td (Ada Lovelace) Tj 0 -14 Td (Next line) Tj ET';
    const { layout, items } = await both(await makeContentPdf({ content }));
    const name = items.find((i) => i.str === 'Ada Lovelace');
    const region = regionFromTextItem(name);
    const glyphs = glyphsInRegion(layout.glyphs, region);
    expect(glyphs).toHaveLength('Ada Lovelace'.length);
    expect(regionCoverage(glyphs, region)).toBeGreaterThan(0.95);
  });
});

describe('inspectTextRegion', () => {
  it('describes editable text with a matching standard font and color', async () => {
    const content = 'BT /F2 16 Tf 0 0 0.8 rg 72 700 Td (Serif heading) Tj ET';
    const pdf = await makeContentPdf({ content, fonts: { F2: 'Times-Bold' } });
    const { doc, items } = await both(pdf);
    const result = inspectTextRegion(doc.getPage(0), regionFromTextItem(items[0]));
    expect(result).toMatchObject({ editable: true, font: 'Times-Bold', color: '#0000cc', spaces: 1 });
    // Times-Bold widths at 16 pt: "Serifheading" and one space (250 units).
    const width = [...'Serifheading'].reduce((n, ch) => n + timesBold.widthOfTextAtSize(ch, 16), 0);
    expect(result.glyphWidth).toBeCloseTo(width, 3);
    expect(result.spaceWidth).toBeCloseTo(4, 3);
  });

  it('refuses invisible text, as in scanned pages', async () => {
    const pdf = await makeContentPdf({ content: 'BT /F1 12 Tf 3 Tr 72 700 Td (OCR text) Tj ET' });
    const { doc, items } = await both(pdf);
    const result = inspectTextRegion(doc.getPage(0), regionFromTextItem(items[0]));
    expect(result.editable).toBe(false);
    expect(result.reason).toMatch(/invisible/);
  });

  it('works on pages that were already rotated or cropped', async () => {
    const bytes = await makeMixedPdf();
    for (const index of [0, 1]) {
      const { doc, items } = await both(bytes, index);
      const body = items.find((i) => /body text/.test(i.str));
      const result = inspectTextRegion(doc.getPage(index), regionFromTextItem(body));
      expect(result).toMatchObject({ editable: true, font: 'Helvetica-Bold' });
    }
  });
});

describe('fonts', () => {
  it('maps font names to standard fonts', () => {
    expect(standardFontForName('Arial,BoldItalic')).toBe('Helvetica-BoldOblique');
    expect(standardFontForName('TimesNewRomanPS-ItalicMT')).toBe('Times-Italic');
    expect(standardFontForName('Courier')).toBe('Courier');
    expect(standardFontForName('ABCDEF+Calibri')).toBe(null);
  });

  it('chooses a similar standard font from names and flags', () => {
    expect(closestStandardFont({ baseFont: 'Calibri-Bold', flags: 32 })).toBe('Helvetica-Bold');
    expect(closestStandardFont({ baseFont: 'Georgia-Italic', flags: 0 })).toBe('Times-Italic');
    expect(closestStandardFont({ baseFont: 'Unknown', flags: 2 })).toBe('Times-Roman');
    expect(closestStandardFont({ baseFont: 'Consolas', flags: 0 })).toBe('Courier');
    expect(closestStandardFont({ baseFont: 'SourceSansPro-Regular', flags: 2 })).toBe('Helvetica');
    expect(closestStandardFont({ baseFont: 'X', flags: 0, fontWeight: 700, italicAngle: -12 })).toBe('Helvetica-BoldOblique');
  });

  it('marks fonts it cannot measure as unsupported', () => {
    expect(fontInfo(undefined)).toMatchObject({ supported: false });
  });
});
