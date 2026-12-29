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
 * ascent. The app measures the real value for each font in the browser at
 * startup; this default is for tests and for the moment before fonts load.
 */
export const DEFAULT_TEXT_METRICS = Object.freeze({ lineHeight: TEXT_LINE_HEIGHT, baseline: 0.9467 });

/**
 * The fonts text can be written in: pdf-lib's standard fonts. Each is shown
 * on screen in a font with the same character widths: Liberation Sans for
 * Helvetica, Tinos for Times, Cousine for Courier.
 */
export const FONT_FAMILIES = Object.freeze({
  sans: { label: 'Sans', css: "'PDF Editor Sans', Helvetica, Arial, sans-serif", fonts: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'] },
  serif: { label: 'Serif', css: "Tinos, 'Times New Roman', Times, serif", fonts: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'] },
  mono: { label: 'Mono', css: "Cousine, 'Courier New', Courier, monospace", fonts: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'] },
});

export const DEFAULT_FONT = 'Helvetica';

/** Family and style of a standard font name; unknown names are Helvetica. */
export function describeFont(fontName) {
  for (const [family, { fonts }] of Object.entries(FONT_FAMILIES)) {
    const index = fonts.indexOf(fontName);
    if (index !== -1) return { family, bold: index === 1 || index === 3, italic: index >= 2, name: fontName };
  }
  return { family: 'sans', bold: false, italic: false, name: DEFAULT_FONT };
}

/** The standard font for a family and style. */
export function fontName(family, { bold = false, italic = false } = {}) {
  const fonts = (FONT_FAMILIES[family] ?? FONT_FAMILIES.sans).fonts;
  return fonts[(italic ? 2 : 0) + (bold ? 1 : 0)];
}

/** CSS font properties for a standard font. */
export function cssFont(name) {
  const { family, bold, italic } = describeFont(name);
  return { family: FONT_FAMILIES[family].css, weight: bold ? '700' : '400', style: italic ? 'italic' : 'normal' };
}

/** Text metrics for a font, from a map of measured metrics or one value for all. */
export function metricsFor(textMetrics, name) {
  if (!textMetrics) return DEFAULT_TEXT_METRICS;
  if (typeof textMetrics.baseline === 'number') return textMetrics;
  return textMetrics[describeFont(name).name] ?? DEFAULT_TEXT_METRICS;
}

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
