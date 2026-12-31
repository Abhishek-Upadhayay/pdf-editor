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
 * The text styles: a family (sans, serif, mono) with bold and italic. Each
 * is named after the standard PDF font that draws most Latin text in it.
 * On screen it's shown in a font with the same character widths (Arimo for
 * Helvetica, Tinos for Times, Cousine for Courier), followed by fonts for
 * other scripts; text/catalog.js keeps the PDF in the same order.
 */
export const OTHER_LATIN = Object.freeze({ sans: ['serif', 'mono'], serif: ['sans', 'mono'], mono: ['sans', 'serif'] });

/** CSS family names of the screen fonts (registered by ui/fonts.js). */
export const SCREEN_FAMILY = Object.freeze({ sans: 'PDFE Sans', serif: 'PDFE Serif', mono: 'PDFE Mono' });

const cssStack = (family) =>
  [`'${SCREEN_FAMILY[family]}'`, 'var(--pdfe-fallbacks)', ...OTHER_LATIN[family].map((other) => `'${SCREEN_FAMILY[other]}'`),
    family === 'mono' ? 'monospace' : family === 'serif' ? 'serif' : 'sans-serif'].join(', ');

export const FONT_FAMILIES = Object.freeze({
  sans: { label: 'Sans', css: cssStack('sans'), fonts: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'] },
  serif: { label: 'Serif', css: cssStack('serif'), fonts: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'] },
  mono: { label: 'Mono', css: cssStack('mono'), fonts: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'] },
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

/*
 * Besides font and size, a text box can carry how its lines are drawn to
 * look like the text it replaces: `scaleX` stretches or narrows the glyphs
 * along the line (another font's widths), and `fitWidth` (points) is the
 * width a line of justified text spans, so a changed line still reaches
 * both margins.
 */

/** Lines are only stretched to fill a width they nearly fill already. */
export const MIN_FILL = 0.7;
/** And only squeezed by this much (em per space) to fit it. */
export const MAX_SQUEEZE = 0.05;

/**
 * The extra space (em, negative to squeeze) after each space that makes
 * one line span `fitWidth`, or 0. Spaces after the last word don't count,
 * as they don't move any text.
 * @param {number} width - the line's natural width, em
 * @param {number} spaces - spaces before its last visible character
 */
export function justifiedSpacing(width, spaces, { fontSize, scaleX = 1, fitWidth }) {
  if (!fitWidth || spaces === 0 || width <= 0) return 0;
  const target = fitWidth / (fontSize * scaleX);
  const spacing = (target - width) / spaces;
  if (width < MIN_FILL * target || spacing < -MAX_SQUEEZE) return 0;
  return spacing;
}

export const MIN_FONT_SIZE = 6;
export const MAX_FONT_SIZE = 144;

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
