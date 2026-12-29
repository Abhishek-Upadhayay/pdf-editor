import { PDFDocument, StandardFonts } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { countUnsupported, parseHexColor, sanitizeText } from '../src/text.js';

let helvetica;

beforeAll(async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  helvetica = new Set(font.getCharacterSet());
});

describe('sanitizeText', () => {
  it('keeps Latin-1 text and line breaks', () => {
    expect(sanitizeText('Café – €5\nÜber', helvetica)).toEqual({ text: 'Café – €5\nÜber', replaced: 0 });
  });

  it('replaces characters Helvetica cannot encode', () => {
    expect(sanitizeText('OK ✓ 😀 日本', helvetica)).toEqual({ text: 'OK ? ? ??', replaced: 4 });
  });

  it('normalizes line endings, tabs and decomposed accents', () => {
    const decomposed = 'Cafe\u0301';
    expect(sanitizeText(`a\r\nb\rc\td ${decomposed}`, helvetica)).toEqual({ text: 'a\nb\nc    d Café', replaced: 0 });
  });

  it('counts unsupported characters', () => {
    expect(countUnsupported('fine', helvetica)).toBe(0);
    expect(countUnsupported('→→', helvetica)).toBe(2);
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
