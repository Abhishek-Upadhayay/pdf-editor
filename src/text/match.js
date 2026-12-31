import { layoutText } from './layout.js';

/**
 * How a replacement for text already in a PDF should be drawn, to look
 * like the text it replaces when it's in another font: as wide as the
 * original font drew the same characters (`scaleX`), and for justified
 * text, as wide as the line was (`fitWidth`, so a changed line still
 * reaches both margins). Other lines keep the width of their gaps
 * (`wordSpacing`), so the words that don't change stay where they were.
 */

const MIN_SCALE = 0.8;
const MAX_SCALE = 1.25;
/** Spaces wider than the PDF font's own by this much (em) mean justified text. */
const SPREAD_GAP = 0.03;
/** Without space characters to compare with, wider than the editor font's by this much. */
const JUSTIFIED_GAP = 0.12;
/** Limits (em) to how much wider or narrower than the font's own spaces are kept. */
const MAX_WIDER = 0.4;
const MAX_TIGHTER = 0.15;

const isSpace = (glyph) => glyph.unicode === ' ' || glyph.unicode === '\u00a0';

/**
 * @param {object} original
 * @param {string} original.text - as the PDF reads
 * @param {string} original.font - the style the replacement is drawn in
 * @param {number} original.size - font size, points
 * @param {number} original.glyphWidth - how wide the PDF draws its characters, spaces left out (points)
 * @param {number} [original.spaceWidth] - how wide its font draws its space characters, spacing left out (points)
 * @param {number} [original.spaces] - its space characters; PDFs often have none and place words apart
 * @param {number} original.length - how long the line is on the page (points)
 * @param {object} fonts - see text/layout.js
 * @returns {Promise<{ scaleX: number, fitWidth: number | null, wordSpacing: number }>} `wordSpacing`
 *   (em) for lines that aren't justified: the extra space after each space that keeps their gaps
 */
export async function matchExistingText({ text, font, size, glyphWidth, spaceWidth: pdfSpaceWidth = 0, spaces: pdfSpaces = 0, length }, fonts) {
  const layout = await layoutText(text, font, fonts);
  const [line] = layout.lines;
  if (!line || layout.lines.length !== 1 || !size) return { scaleX: 1, fitWidth: null, wordSpacing: 0 };
  let spaceWidth = 0;
  let spaces = 0;
  for (const run of line.runs) {
    for (const glyph of run.glyphs) {
      if (!isSpace(glyph)) continue;
      spaceWidth += glyph.advance;
      spaces += 1;
    }
  }
  const ownWidth = (line.width - spaceWidth) * size;
  let scaleX = ownWidth > 0 && glyphWidth > 0 ? glyphWidth / ownWidth : 1;
  if (!Number.isFinite(scaleX) || Math.abs(scaleX - 1) < 0.02) scaleX = 1;
  scaleX = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scaleX));
  if (!spaces || !(length > 0)) return { scaleX, fitWidth: null, wordSpacing: 0 };
  // How much wider than the editor font's spaces the line's gaps are (em,
  // as drawn: narrowed or stretched with the glyphs).
  const natural = line.width * size * scaleX;
  const extra = (length - natural) / spaces / (size * scaleX);
  // Justified text is spaced wider than its font's spaces.
  const spread = pdfSpaces ? (length - glyphWidth - pdfSpaceWidth) / pdfSpaces / size : null;
  const justified = spaces >= 2 && (spread !== null ? spread > SPREAD_GAP : extra > JUSTIFIED_GAP);
  if (justified) return { scaleX, fitWidth: length, wordSpacing: 0 };
  const wordSpacing = Math.min(MAX_WIDER, Math.max(-MAX_TIGHTER, extra));
  return { scaleX, fitWidth: null, wordSpacing: Math.abs(wordSpacing) < 0.005 ? 0 : wordSpacing };
}
