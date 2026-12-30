import { describe, expect, it } from 'vitest';
import { parseHexColor } from '../src/text.js';
import { parseRanges, rangesContain, standardCatalog } from '../src/text/catalog.js';
import { normalizeText } from '../src/text/layout.js';
import { fontsAvailable, testFonts } from './font-helpers.js';

describe('normalizeText', () => {
  it('normalizes line endings, tabs and decomposed accents', () => {
    const decomposed = 'Cafe\u0301';
    expect(normalizeText(`a\r\nb\rc\td ${decomposed}`)).toBe('a\nb\nc    d Café');
  });
});

describe('ranges', () => {
  it('parses and searches code point ranges', () => {
    const ranges = parseRanges('20-7e,a0,900-97f');
    expect(ranges).toEqual([[0x20, 0x7e], [0xa0, 0xa0], [0x900, 0x97f]]);
    expect(rangesContain(ranges, 0x41)).toBe(true);
    expect(rangesContain(ranges, 0xa0)).toBe(true);
    expect(rangesContain(ranges, 0xa1)).toBe(false);
    expect(rangesContain(ranges, 0x915)).toBe(true);
  });
});

describe('standard fonts only', () => {
  it('covers Latin-1 and common symbols, nothing else', () => {
    const catalog = standardCatalog();
    expect(catalog.covers('Helvetica', 'é'.codePointAt(0))).toBe(true);
    expect(catalog.covers('Helvetica', '€'.codePointAt(0))).toBe(true);
    expect(catalog.covers('Helvetica', 'ж'.codePointAt(0))).toBe(false);
    expect(catalog.covers('Helvetica', 'ह'.codePointAt(0))).toBe(false);
  });
});

describe.runIf(fontsAvailable)('the font catalog', () => {
  const { catalog } = testFonts();
  const faceOf = (fontName, text) => catalog.faceForCluster(catalog.stack(fontName), [...text].map((c) => c.codePointAt(0)));

  it('uses the standard font where its widths match the screen font', () => {
    expect(faceOf('Helvetica', 'a')).toMatchObject({ kind: 'standard', standard: 'Helvetica' });
    expect(faceOf('Times-Bold', '€')).toMatchObject({ kind: 'standard', standard: 'Times-Bold' });
    // Arimo draws ƒ narrower than Helvetica does, so it's embedded from Arimo.
    expect(faceOf('Helvetica', 'ƒ')).toMatchObject({ kind: 'embedded', file: 'Arimo-Regular.ttf' });
  });

  it('draws more Latin, Greek and Cyrillic with the screen font itself', () => {
    expect(faceOf('Helvetica', 'ą')).toMatchObject({ file: 'Arimo-Regular.ttf' });
    expect(faceOf('Times-Italic', 'ж')).toMatchObject({ file: 'Tinos-Italic.ttf' });
    expect(faceOf('Courier-Bold', 'Ω')).toMatchObject({ file: 'Cousine-Bold.ttf' });
    expect(faceOf('Helvetica', 'ệ')).toMatchObject({ file: 'Arimo-Regular.ttf' });
  });

  it('has a font for every script the editor reads', () => {
    const samples = {
      'हिन्दी': 'NotoSansDevanagari', 'বাংলা': 'NotoSansBengali', 'ਪੰਜਾਬੀ': 'NotoSansGurmukhi', 'ગુજરાતી': 'NotoSansGujarati',
      'ଓଡ଼ିଆ': 'NotoSansOriya', 'தமிழ்': 'NotoSansTamil', 'తెలుగు': 'NotoSansTelugu', 'ಕನ್ನಡ': 'NotoSansKannada',
      'മലയാളം': 'NotoSansMalayalam', 'සිංහල': 'NotoSansSinhala', 'العربية': 'NotoSansArabic', 'ไทย': 'NotoSansThai',
      'ລາວ': 'NotoSansLao', 'ខ្មែរ': 'NotoSansKhmer', 'မြန်မာ': 'NotoSansMyanmar', 'བོད': 'NotoSerifTibetan',
      'አማርኛ': 'NotoSansEthiopic', 'Հայ': 'NotoSansArmenian', 'ქართ': 'NotoSansGeorgian', '中文': 'NotoSansSC', 'ひらがな': 'NotoSansSC', '한국어': 'NotoSansKR',
      '✓': 'NotoSansSymbols2',
    };
    for (const [text, font] of Object.entries(samples)) {
      for (const ch of new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)) {
        const face = faceOf('Helvetica', ch.segment);
        expect(face?.file, `${ch.segment} in ${text}`).toMatch(new RegExp(`^${font}`));
      }
    }
  });

  it('uses bold script fonts for bold text, regular ones for italic', () => {
    expect(faceOf('Helvetica-Bold', 'क')).toMatchObject({ file: 'NotoSansDevanagari-Bold.ttf' });
    expect(faceOf('Helvetica-Oblique', 'क')).toMatchObject({ file: 'NotoSansDevanagari-Regular.ttf' });
    expect(faceOf('Helvetica-Bold', '中')).toMatchObject({ file: 'NotoSansSC-Regular.ttf' });
  });

  it('keeps a cluster in one font', () => {
    // "क्ष" is three characters, all Devanagari.
    expect(faceOf('Helvetica', 'क्ष').file).toBe('NotoSansDevanagari-Regular.ttf');
    // Joiners go with their cluster.
    expect(faceOf('Helvetica', 'क्\u200d').file).toBe('NotoSansDevanagari-Regular.ttf');
  });

  it('knows which characters no font has', () => {
    expect(catalog.covers('Helvetica', '😀'.codePointAt(0))).toBe(false);
    expect(catalog.covers('Helvetica', 'ह'.codePointAt(0))).toBe(true);
    expect(faceOf('Helvetica', '😀')).toBe(null);
  });
});

describe('parseHexColor', () => {
  it('parses six-digit hex colors', () => {
    expect(parseHexColor('#ff8000')).toEqual({ r: 1, g: 128 / 255, b: 0 });
    expect(parseHexColor('#FFFFFF')).toEqual({ r: 1, g: 1, b: 1 });
  });

  it('falls back to black', () => {
    expect(parseHexColor('red')).toEqual({ r: 0, g: 0, b: 0 });
    expect(parseHexColor(undefined)).toEqual({ r: 0, g: 0, b: 0 });
  });
});
