import { Font as StandardFontMetrics } from '@pdf-lib/standard-fonts';
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';
import { parseContentStream, PdfName, PdfString } from './content-stream.js';
import {
  StandardEncoding,
  SymbolSetEncoding,
  WinAnsiEncoding,
  ZapfDingbatsEncoding,
  encodingByName,
} from './encodings.js';

/**
 * What the text-layout code needs to know about a font: how a string splits
 * into character codes, how wide each code is, and enough about its look to
 * pick a similar standard font for replacement text.
 *
 * Fonts this can't measure reliably are returned with `supported: false`
 * and a reason; text in them can't be edited.
 */

const name = (dict, key) => {
  const value = dict?.lookup(PDFName.of(key));
  return value instanceof PDFName ? value.decodeText() : null;
};
const number = (dict, key, fallback = null) => {
  const value = dict?.lookup(PDFName.of(key));
  return value instanceof PDFNumber ? value.asNumber() : fallback;
};
const numbers = (array) => {
  if (!(array instanceof PDFArray)) return null;
  const out = [];
  for (let i = 0; i < array.size(); i++) {
    const value = array.lookup(i);
    out.push(value instanceof PDFNumber ? value.asNumber() : 0);
  }
  return out;
};

/** Decoded bytes of a stream, or throws for filters pdf-lib can't decode. */
export function streamBytes(stream) {
  if (stream instanceof PDFRawStream) {
    const parms = stream.dict.lookup(PDFName.of('DecodeParms'));
    const predictor = parms instanceof PDFDict ? number(parms, 'Predictor', 1) : 1;
    if (predictor > 1) throw new Error('Stream uses a predictor.');
    return decodePDFRawStream(stream).decode();
  }
  if (typeof stream?.getUnencodedContents === 'function') return stream.getUnencodedContents();
  if (typeof stream?.getContents === 'function') return stream.getContents();
  throw new Error('Not a stream.');
}

// ---------- Standard 14 fonts ----------

const STANDARD_METRICS = new Map();
function standardMetrics(fontName) {
  if (!STANDARD_METRICS.has(fontName)) STANDARD_METRICS.set(fontName, StandardFontMetrics.load(fontName));
  return STANDARD_METRICS.get(fontName);
}

/**
 * The standard 14 font a font name refers to, e.g. "Arial,Bold" ->
 * "Helvetica-Bold", or null.
 */
export function standardFontForName(baseFont) {
  const n = (baseFont ?? '').replace(/^[A-Z]{6}\+/, '').toLowerCase().replace(/[\s_]/g, '');
  const bold = /bold|black|heavy/.test(n);
  const italic = /italic|oblique/.test(n);
  if (n.startsWith('symbol')) return 'Symbol';
  if (n.includes('zapfdingbats') || n.startsWith('dingbats')) return 'ZapfDingbats';
  if (n.startsWith('courier')) {
    return `Courier${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}`;
  }
  if (n.startsWith('times')) {
    if (bold && italic) return 'Times-BoldItalic';
    if (bold) return 'Times-Bold';
    if (italic) return 'Times-Italic';
    return 'Times-Roman';
  }
  if (n.startsWith('helvetica') || n.startsWith('arial')) {
    return `Helvetica${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}`;
  }
  return null;
}

// ---------- Simple fonts ----------

function simpleEncoding(font, { standardName, subtype }) {
  const encoding = font.lookup(PDFName.of('Encoding'));
  let base;
  if (standardName === 'Symbol') base = SymbolSetEncoding;
  else if (standardName === 'ZapfDingbats') base = ZapfDingbatsEncoding;
  else base = subtype === 'TrueType' ? WinAnsiEncoding : StandardEncoding;

  if (encoding instanceof PDFName) return encodingByName(encoding.decodeText()) ?? base;
  if (!(encoding instanceof PDFDict)) return base;

  const table = [...(encodingByName(name(encoding, 'BaseEncoding')) ?? base)];
  const differences = encoding.lookup(PDFName.of('Differences'));
  if (differences instanceof PDFArray) {
    let code = 0;
    for (let i = 0; i < differences.size(); i++) {
      const entry = differences.lookup(i);
      if (entry instanceof PDFNumber) code = entry.asNumber();
      else if (entry instanceof PDFName) table[code++] = entry.decodeText();
    }
  }
  return table;
}

function simpleFont(font, subtype) {
  const baseFont = name(font, 'BaseFont') ?? '';
  const standardName = standardFontForName(baseFont);
  const descriptor = font.lookup(PDFName.of('FontDescriptor'));
  const firstChar = number(font, 'FirstChar', 0);
  const widths = numbers(font.lookup(PDFName.of('Widths')));
  const missingWidth = number(descriptor, 'MissingWidth', 0);
  const info = describe(baseFont, descriptor);

  let width;
  if (widths) {
    width = (code) => {
      const w = widths[code - firstChar];
      return w === undefined ? missingWidth : w;
    };
  } else if (standardName) {
    const metrics = standardMetrics(standardName);
    const encoding = simpleEncoding(font, { standardName, subtype });
    width = (code) => metrics.getWidthOfGlyph(encoding[code]) ?? 0;
  } else {
    return { ...info, supported: false, reason: 'Font has no width table.' };
  }

  return {
    ...info,
    supported: true,
    kind: 'simple',
    vertical: false,
    scale: 0.001,
    split: (bytes) => Array.from(bytes, (code, i) => ({ code, start: i, end: i + 1 })),
    width,
    isWordSpace: (code, length) => code === 32 && length === 1,
  };
}

function type3Font(font) {
  const matrix = numbers(font.lookup(PDFName.of('FontMatrix'))) ?? [0.001, 0, 0, 0.001, 0, 0];
  const info = describe(name(font, 'Name') ?? 'Type3', font.lookup(PDFName.of('FontDescriptor')));
  if (matrix[1] !== 0 || matrix[2] !== 0 || matrix[0] === 0) {
    return { ...info, supported: false, reason: 'Type3 font with a rotated matrix.' };
  }
  const firstChar = number(font, 'FirstChar', 0);
  const widths = numbers(font.lookup(PDFName.of('Widths'))) ?? [];
  return {
    ...info,
    supported: true,
    kind: 'type3',
    vertical: false,
    scale: matrix[0],
    split: (bytes) => Array.from(bytes, (code, i) => ({ code, start: i, end: i + 1 })),
    width: (code) => widths[code - firstChar] ?? 0,
    isWordSpace: (code, length) => code === 32 && length === 1,
  };
}

// ---------- Composite (Type0) fonts ----------

const bytesOf = (value) => (value instanceof PdfString ? Array.from(value.bytes) : null);
const codeValue = (bytes) => bytes.reduce((n, b) => n * 256 + b, 0);

/** Codespace ranges and CID mappings of an embedded CMap stream. */
function parseEmbeddedCMap(stream) {
  const operations = parseContentStream(streamBytes(stream));
  const codespaces = [];
  const ranges = [];
  const chars = new Map();
  let vertical = false;
  let usesIdentity = false;
  for (const { operator, operands } of operations) {
    if (operator === 'endcodespacerange') {
      for (let i = 0; i + 1 < operands.length; i += 2) {
        const lo = bytesOf(operands[i]);
        const hi = bytesOf(operands[i + 1]);
        if (lo && hi && lo.length === hi.length) codespaces.push({ lo, hi });
      }
    } else if (operator === 'endcidrange') {
      for (let i = 0; i + 2 < operands.length; i += 3) {
        const lo = bytesOf(operands[i]);
        const hi = bytesOf(operands[i + 1]);
        if (lo && hi && typeof operands[i + 2] === 'number') {
          ranges.push({ lo: codeValue(lo), hi: codeValue(hi), cid: operands[i + 2], length: lo.length });
        }
      }
    } else if (operator === 'endcidchar') {
      for (let i = 0; i + 1 < operands.length; i += 2) {
        const code = bytesOf(operands[i]);
        if (code && typeof operands[i + 1] === 'number') chars.set(`${code.length}:${codeValue(code)}`, operands[i + 1]);
      }
    } else if (operator === 'def' && operands[0] instanceof PdfName && operands[0].raw === 'WMode') {
      vertical = operands[1] === 1;
    } else if (operator === 'usecmap' && operands[0] instanceof PdfName) {
      if (/^Identity-[HV]$/.test(operands[0].raw)) usesIdentity = true;
      else throw new Error(`CMap uses ${operands[0].raw}.`);
    }
  }
  if (usesIdentity) codespaces.push({ lo: [0, 0], hi: [255, 255] });
  if (codespaces.length === 0) throw new Error('CMap has no codespace.');
  return {
    codespaces,
    vertical,
    cid(code, length) {
      const char = chars.get(`${length}:${code}`);
      if (char !== undefined) return char;
      const range = ranges.find((r) => r.length === length && code >= r.lo && code <= r.hi);
      if (range) return range.cid + (code - range.lo);
      return usesIdentity && length === 2 ? code : 0;
    },
  };
}

function splitByCodespace(codespaces) {
  const lengths = [...new Set(codespaces.map((c) => c.lo.length))].sort((a, b) => a - b);
  const matches = (bytes, at, length) =>
    codespaces.some((c) => c.lo.length === length && c.lo.every((lo, i) => bytes[at + i] >= lo && bytes[at + i] <= c.hi[i]));
  return (bytes) => {
    const out = [];
    let i = 0;
    while (i < bytes.length) {
      let length = lengths.find((n) => i + n <= bytes.length && matches(bytes, i, n));
      // No match: take the shortest code, as viewers do.
      if (!length) length = Math.min(lengths[0], bytes.length - i);
      out.push({ code: codeValue(Array.from(bytes.subarray(i, i + length))), start: i, end: i + length });
      i += length;
    }
    return out;
  };
}

function cidWidths(descendant) {
  const defaultWidth = number(descendant, 'DW', 1000);
  const w = descendant.lookup(PDFName.of('W'));
  const singles = new Map();
  const ranges = [];
  if (w instanceof PDFArray) {
    let i = 0;
    while (i < w.size()) {
      const first = w.lookup(i);
      const second = w.lookup(i + 1);
      if (!(first instanceof PDFNumber)) break;
      if (second instanceof PDFArray) {
        numbers(second).forEach((width, k) => singles.set(first.asNumber() + k, width));
        i += 2;
      } else {
        const third = w.lookup(i + 2);
        if (!(second instanceof PDFNumber) || !(third instanceof PDFNumber)) break;
        ranges.push([first.asNumber(), second.asNumber(), third.asNumber()]);
        i += 3;
      }
    }
  }
  return {
    hasTable: singles.size > 0 || ranges.length > 0,
    width(cid) {
      if (singles.has(cid)) return singles.get(cid);
      const range = ranges.find(([lo, hi]) => cid >= lo && cid <= hi);
      return range ? range[2] : defaultWidth;
    },
  };
}

function type0Font(font) {
  const baseFont = (name(font, 'BaseFont') ?? '').replace(/-Identity-[HV]$/, '');
  const descendants = font.lookup(PDFName.of('DescendantFonts'));
  const descendant = descendants instanceof PDFArray ? descendants.lookup(0) : null;
  if (!(descendant instanceof PDFDict)) {
    return { ...describe(baseFont, null), supported: false, reason: 'Composite font without a descendant.' };
  }
  const info = describe(baseFont, descendant.lookup(PDFName.of('FontDescriptor')));
  const widths = cidWidths(descendant);
  const encoding = font.lookup(PDFName.of('Encoding'));

  let split;
  let cid;
  let vertical = false;
  if (encoding instanceof PDFName) {
    const cmap = encoding.decodeText();
    vertical = /-V$/.test(cmap);
    if (cmap === 'Identity-H' || cmap === 'Identity-V') {
      split = splitByCodespace([{ lo: [0, 0], hi: [255, 255] }]);
      cid = (code) => code;
    } else if (/-UCS2-[HV]$/.test(cmap) && !widths.hasTable) {
      // Every glyph has the default width, so the code-to-CID map isn't needed.
      split = splitByCodespace([{ lo: [0, 0], hi: [255, 255] }]);
      cid = () => 0;
    } else {
      return { ...info, supported: false, reason: `Unsupported CMap ${cmap}.` };
    }
  } else if (encoding instanceof PDFStream) {
    try {
      const cmap = parseEmbeddedCMap(encoding);
      vertical = cmap.vertical;
      split = splitByCodespace(cmap.codespaces);
      cid = (code, length) => cmap.cid(code, length);
    } catch (error) {
      return { ...info, supported: false, reason: error.message };
    }
  } else {
    return { ...info, supported: false, reason: 'Composite font without an encoding.' };
  }

  if (vertical) return { ...info, supported: false, reason: 'Vertical text.' };
  return {
    ...info,
    supported: true,
    kind: 'type0',
    vertical,
    scale: 0.001,
    split,
    width: (code, length = 2) => widths.width(cid(code, length)),
    isWordSpace: (code, length) => code === 32 && length === 1,
  };
}

// ---------- Look ----------

/** Name and style hints for choosing a similar standard font. */
function describe(baseFont, descriptor) {
  const fontName = (baseFont || name(descriptor, 'FontName') || '').replace(/^[A-Z]{6}\+/, '');
  return {
    baseFont: fontName,
    flags: number(descriptor, 'Flags', 0),
    fontWeight: number(descriptor, 'FontWeight', null),
    italicAngle: number(descriptor, 'ItalicAngle', 0),
  };
}

const cache = new WeakMap();

/** Font information for a font dictionary, cached per dictionary. */
export function fontInfo(fontDict) {
  if (!(fontDict instanceof PDFDict)) return { supported: false, reason: 'Missing font.', baseFont: '' };
  if (cache.has(fontDict)) return cache.get(fontDict);
  let info;
  try {
    const subtype = name(fontDict, 'Subtype');
    if (subtype === 'Type0') info = type0Font(fontDict);
    else if (subtype === 'Type3') info = type3Font(fontDict);
    else if (subtype === 'Type1' || subtype === 'MMType1' || subtype === 'TrueType') info = simpleFont(fontDict, subtype);
    else info = { ...describe(name(fontDict, 'BaseFont'), null), supported: false, reason: `Unknown font type ${subtype}.` };
  } catch (error) {
    info = { supported: false, reason: error.message, baseFont: '' };
  }
  cache.set(fontDict, info);
  return info;
}
