import {
  PDFHexString,
  PDFNumber,
  PDFOperator,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setFillingRgbColor,
} from 'pdf-lib';
import { cosSin, offsetAlongAxes, textLineOrigin } from '../geometry.js';
import { parseHexColor } from '../text.js';
import { layoutAnnotationText } from '../text/layout.js';
import { EmbeddedFont } from './font-embedder.js';

/**
 * Draws text annotations into a PDF exactly as the editor lays them out
 * (see text/layout.js): each run in its own font, glyphs placed with the
 * shaper's positions, right-to-left lines aligned to the right of the box.
 *
 * Fonts are embedded once per document. Characters a standard font can
 * draw use it; everything else comes from embedded subsets of the fonts
 * the screen uses.
 */

const op = (name, ...args) => PDFOperator.of(name, args);
const num = (n) => PDFNumber.of(Math.round(n * 1000) / 1000);
/** Matrix coefficients need more digits: an error grows along the line. */
const coefficient = (n) => PDFNumber.of(Math.round(n * 1e6) / 1e6);

/** Font flags for the PDF font descriptor (PDF 32000-1, 9.8.2). */
function descriptorFlags(face) {
  let flags = 4; // symbolic: glyphs are addressed by ID
  if (face.file?.startsWith('Cousine')) flags |= 1; // fixed pitch
  if (face.file?.startsWith('Tinos') || face.file?.startsWith('NotoSerif')) flags |= 2; // serif
  if (/Italic/.test(face.file ?? '')) flags |= 64;
  return flags;
}

/**
 * @param {import('pdf-lib').PDFDocument} out
 * @param {{ catalog: import('../text/catalog.js').FontCatalog, getFont: (file: string) => Promise<any> }} fonts
 */
export function createTextWriter(out, fonts) {
  const standard = new Map();
  const embedded = new Map();
  const resources = new Map();

  async function fontFor(face) {
    if (face.kind === 'standard') {
      if (!standard.has(face.standard)) standard.set(face.standard, out.embedFont(face.standard));
      const font = await standard.get(face.standard);
      return { ref: font.ref, tag: face.standard, embedded: null };
    }
    if (!embedded.has(face.file)) {
      embedded.set(face.file, fonts.getFont(face.file).then((font) => {
        const result = new EmbeddedFont(out, font);
        result.flags = descriptorFlags(face);
        return result;
      }));
    }
    const font = await embedded.get(face.file);
    return { ref: font.ref, tag: font.baseName.split('+')[1].replace(/[^A-Za-z0-9]/g, '').slice(0, 24), embedded: font };
  }

  /** The page's resource name for a font, added on first use. */
  function resourceName(pdfPage, ref, tag) {
    const key = `${pdfPage.ref.toString()} ${ref.toString()}`;
    if (!resources.has(key)) resources.set(key, pdfPage.node.newFontDictionary(tag, ref));
    return resources.get(key);
  }

  /**
   * Draws one text annotation.
   * @param {{ lineHeight: number, baseline: number }} metrics - for its font
   * @returns {Promise<number>} clusters no font has, drawn as "?"
   */
  async function draw(pdfPage, annotation, metrics) {
    const layout = await layoutAnnotationText(annotation, fonts);
    const size = annotation.fontSize;
    // Glyphs stretched or narrowed along the line, as on screen.
    const scaleX = annotation.scaleX ?? 1;
    const boxWidth = Math.max(0, ...layout.lines.map((line) => line.width));
    const [cos, sin] = cosSin(annotation.rotation);
    const { r, g, b } = parseHexColor(annotation.color);

    const ops = [];
    for (const [index, line] of layout.lines.entries()) {
      if (line.blank) continue; // blank lines only take up space
      const offset = layout.direction === 'rtl' ? (boxWidth - line.width) * size * scaleX : 0;
      const start = offsetAlongAxes(textLineOrigin(annotation, index, metrics), annotation.rotation, offset, 0);
      ops.push(op('Tm', coefficient(cos * scaleX), coefficient(sin * scaleX), coefficient(-sin), coefficient(cos), num(start.x), num(start.y)));
      let rise = 0;
      for (const run of line.runs) {
        if (run.glyphs.length === 0) continue;
        const font = await fontFor(run.face);
        ops.push(op('Tf', resourceName(pdfPage, font.ref, font.tag), num(size)));
        const code = font.embedded
          ? (glyph) => font.embedded.cid(glyph.glyph, glyph.unicode).toString(16).padStart(4, '0')
          : (glyph) => glyph.code.toString(16).padStart(2, '0');

        let elements = [];
        let hex = '';
        let lastInvisible = false;
        const flushHex = () => {
          if (hex) elements.push(PDFHexString.of(hex.toUpperCase()));
          hex = '';
        };
        const flushArray = () => {
          flushHex();
          if (elements.length) ops.push(op('TJ', out.context.obj(elements)));
          elements = [];
        };
        const adjust = (em) => {
          // A TJ number n moves the text position by -n/1000 em.
          const n = -em * 1000;
          if (Math.abs(n) < 0.001) return;
          // PDF.js drops a move that follows a glyph it treats as invisible
          // (one standing for a zero-width space), so start a new array.
          if (lastInvisible) flushArray();
          flushHex();
          elements.push(num(n));
        };

        run.glyphs.forEach((glyph, i) => {
          const previous = run.glyphs[i - 1];
          adjust(previous ? previous.advance + glyph.xOffset - previous.xOffset - previous.defaultAdvance : glyph.xOffset);
          const wanted = glyph.yOffset * size;
          if (Math.abs(wanted - rise) > 0.0005) {
            flushArray();
            ops.push(op('Ts', num(wanted)));
            rise = wanted;
          }
          hex += code(glyph);
          lastInvisible = glyph.unicode === '\u200b';
        });
        const last = run.glyphs.at(-1);
        adjust(last.advance - last.xOffset - last.defaultAdvance);
        flushArray();
      }
      if (rise !== 0) ops.push(op('Ts', num(0)));
    }
    if (ops.length === 0) return layout.replaced;
    pdfPage.pushOperators(pushGraphicsState(), setFillingRgbColor(r, g, b), beginText(), ...ops, endText(), popGraphicsState());
    return layout.replaced;
  }

  /** Writes the embedded fonts. Call after the last draw(). */
  async function finish() {
    for (const pending of embedded.values()) {
      const font = await pending;
      await font.finish();
    }
  }

  return { draw, finish };
}
