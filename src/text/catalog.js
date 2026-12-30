import { Encodings } from '@pdf-lib/standard-fonts';
import { OTHER_LATIN, describeFont } from '../text.js';

/**
 * Which font draws each character of a text annotation.
 *
 * Every text style (sans, serif or mono, with bold and italic) has a stack
 * of fonts, tried in order:
 * 1. a standard PDF font (Helvetica, Times or Courier), for the characters
 *    it draws exactly as wide as the screen font does;
 * 2. the screen font itself (Arimo, Tinos or Cousine), embedded, for the
 *    rest of what it has: more Latin, Greek, Cyrillic, Hebrew…;
 * 3. Noto fonts for other scripts, embedded. Each owns a set of characters
 *    (public/fonts/fonts.json, made by scripts/prepare-assets.mjs);
 * 4. the other two Latin fonts, for characters only they have.
 * On screen, every font face is registered with exactly these character
 * ranges, so the browser draws each character with the same font as the
 * PDF does.
 */

const STYLE_KEYS = ['regular', 'bold', 'italic', 'boldItalic'];

/** "20-7e,a0" -> [[0x20, 0x7e], [0xa0, 0xa0]] */
export function parseRanges(spec) {
  if (!spec) return [];
  return spec.split(',').map((part) => {
    const [a, b = a] = part.split('-').map((hex) => parseInt(hex, 16));
    return [a, b];
  });
}

/** Whether sorted, non-overlapping ranges contain a code point. */
export function rangesContain(ranges, cp) {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < ranges[mid][0]) hi = mid - 1;
    else if (cp > ranges[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
}

/** The ranges as a CSS unicode-range value. */
export const cssUnicodeRange = (ranges) =>
  ranges.map(([a, b]) => (a === b ? `U+${a.toString(16)}` : `U+${a.toString(16)}-${b.toString(16)}`)).join(', ');

/** Zero-width formatting characters, which go with the font of their cluster. */
export const isIgnorable = (cp) => /\p{Default_Ignorable_Code_Point}/u.test(String.fromCodePoint(cp));

const toRangesFromSet = (codePoints) => {
  const sorted = [...codePoints].sort((a, b) => a - b);
  const ranges = [];
  for (const cp of sorted) {
    const last = ranges.at(-1);
    if (last && cp === last[1] + 1) last[1] = cp;
    else ranges.push([cp, cp]);
  }
  return ranges;
};

const WIN_ANSI = toRangesFromSet(Encodings.WinAnsi.supportedCodePoints.filter((cp) => cp >= 0x20));

/**
 * @typedef {object} Face
 * @property {string} id
 * @property {'standard' | 'embedded'} kind
 * @property {string} [standard] - standard font name, for kind "standard"
 * @property {string} [file] - font file in /fonts, for kind "embedded"
 * @property {string} [screenFile] - the font that shows these characters on screen
 * @property {number[][]} ranges
 */

export class FontCatalog {
  /**
   * @param {object | null} manifest - public/fonts/fonts.json, or null to use
   *   the standard fonts only (Latin-1 and common symbols)
   */
  constructor(manifest) {
    this.manifest = manifest;
    this.latin = {};
    for (const [family, styles] of Object.entries(manifest?.latin ?? {})) {
      this.latin[family] = {};
      for (const [key, entry] of Object.entries(styles)) {
        this.latin[family][key] = { ...entry, ranges: parseRanges(entry.ranges), standardRanges: parseRanges(entry.standardRanges) };
      }
    }
    this.fallback = (manifest?.fallback ?? []).map((entry) => ({ ...entry, ranges: parseRanges(entry.ranges) }));
    this.stacks = new Map();
  }

  /** Whether any font beyond the standard ones is available. */
  get hasUnicodeFonts() {
    return this.fallback.length > 0 || Object.keys(this.latin).length > 0;
  }

  /** The style key and Latin font entry for a standard font name. */
  latinFor(fontName) {
    const { family, bold, italic, name } = describeFont(fontName);
    const key = STYLE_KEYS[(italic ? 2 : 0) + (bold ? 1 : 0)];
    return { family, bold, italic, name, entry: this.latin[family]?.[key] ?? null };
  }

  /**
   * The fonts that draw text in a style, in the order they're tried.
   * @param {string} fontName - a standard font name, e.g. "Times-Bold"
   * @returns {Face[]}
   */
  stack(fontName) {
    const { family, bold, italic, name, entry } = this.latinFor(fontName);
    const cacheKey = `${family}:${name}`;
    if (this.stacks.has(cacheKey)) return this.stacks.get(cacheKey);

    const faces = [];
    if (entry) {
      faces.push({ id: `std:${entry.standard}`, kind: 'standard', standard: entry.standard, screenFile: entry.file, ranges: entry.standardRanges });
      faces.push({ id: `file:${entry.file}`, kind: 'embedded', file: entry.file, screenFile: entry.file, ranges: entry.ranges });
    } else {
      faces.push({ id: `std:${name}`, kind: 'standard', standard: name, screenFile: null, ranges: WIN_ANSI });
    }
    for (const fallback of this.fallback) {
      const file = (bold && fallback.files.bold) || fallback.files.regular;
      faces.push({ id: `file:${file}`, kind: 'embedded', file, screenFile: file, ranges: fallback.ranges, role: fallback.role });
    }
    const key = STYLE_KEYS[(italic ? 2 : 0) + (bold ? 1 : 0)];
    for (const other of OTHER_LATIN[family] ?? []) {
      const otherEntry = this.latin[other]?.[key];
      if (otherEntry) faces.push({ id: `file:${otherEntry.file}`, kind: 'embedded', file: otherEntry.file, screenFile: otherEntry.file, ranges: otherEntry.ranges });
    }
    this.stacks.set(cacheKey, faces);
    return faces;
  }

  /**
   * The face that draws a grapheme cluster: the first that has all of its
   * characters (zero-width formatting characters don't count), or else the
   * first that has its first character. Null if no face has it.
   */
  faceForCluster(faces, codePoints) {
    const needed = codePoints.filter((cp) => !isIgnorable(cp));
    if (needed.length === 0) return faces[0];
    const full = faces.find((face) => needed.every((cp) => rangesContain(face.ranges, cp)));
    if (full) return full;
    return faces.find((face) => rangesContain(face.ranges, needed[0])) ?? null;
  }

  /** Whether some font in the style's stack has a character. */
  covers(fontName, cp) {
    if (isIgnorable(cp)) return true;
    return this.stack(fontName).some((face) => rangesContain(face.ranges, cp));
  }
}

/** A catalog with only the standard PDF fonts. */
export const standardCatalog = () => new FontCatalog(null);
