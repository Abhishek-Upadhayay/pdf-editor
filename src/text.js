/**
 * Text annotation settings shared by the screen overlay and the exporter.
 * On screen, text is laid out by CSS in Liberation Sans (metrically
 * compatible with Helvetica). In the PDF it is drawn line by line in the
 * standard Helvetica font, each line at the same baseline CSS used.
 */

export const TEXT_LINE_HEIGHT = 1.2;

/**
 * Baseline position, in em from the top of the first line, for Liberation
 * Sans at line-height 1.2: half-leading (1.2 − 1.117) / 2 plus the 0.905
 * ascent. The app measures the real value in the browser at startup; this
 * default is for tests and for the moment before the font has loaded.
 */
export const DEFAULT_TEXT_METRICS = Object.freeze({ lineHeight: TEXT_LINE_HEIGHT, baseline: 0.9467 });

export const MIN_FONT_SIZE = 6;
export const MAX_FONT_SIZE = 144;

/**
 * Prepares text for a font that only covers some characters (Helvetica uses
 * WinAnsi encoding). Unsupported characters become "?".
 * @param {string} text
 * @param {Set<number>} supported - code points the font can encode
 * @returns {{ text: string, replaced: number }}
 */
export function sanitizeText(text, supported) {
  const normalized = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  let out = '';
  let replaced = 0;
  for (const char of normalized) {
    if (char === '\n' || supported.has(char.codePointAt(0))) {
      out += char;
    } else {
      out += '?';
      replaced += 1;
    }
  }
  return { text: out, replaced };
}

/** Number of characters in `text` that the font can't encode. */
export function countUnsupported(text, supported) {
  return sanitizeText(text, supported).replaced;
}

/**
 * Parses "#rrggbb" into 0–1 channels. Anything else is black.
 * @returns {{ r: number, g: number, b: number }}
 */
export function parseHexColor(hex) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
  if (!match) return { r: 0, g: 0, b: 0 };
  const [r, g, b] = match.slice(1).map((part) => parseInt(part, 16) / 255);
  return { r, g, b };
}
