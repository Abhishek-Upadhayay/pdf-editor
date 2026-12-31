// PDFs with hand-written content streams, for testing how existing text is
// found and erased. Each builder returns the saved bytes.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';

const LIBERATION_SANS = fileURLToPath(
  new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url),
);

/**
 * One page with the given content stream. `fonts` maps resource names to
 * a standard font name, or to "ttf" for an embedded TrueType font (written
 * as a composite font with Identity-H encoding, like most modern PDFs).
 * `content` may be a function receiving { hex(name, text) } to encode text
 * for a font.
 */
export async function makeContentPdf({ content, fonts = { F1: 'Helvetica' }, size = [612, 792], pages = 1 }) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const embedded = {};
  for (const [name, font] of Object.entries(fonts)) {
    embedded[name] = font === 'ttf'
      ? await doc.embedFont(readFileSync(LIBERATION_SANS), { subset: false })
      : await doc.embedFont(font);
  }
  const hex = (name, text) => embedded[name].encodeText(text).toString();
  const source = typeof content === 'function' ? content({ hex }) : content;

  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(size);
    for (const [name, font] of Object.entries(embedded)) page.node.setFontDictionary(PDFName.of(name), font.ref);
    const stream = doc.context.flateStream(source);
    page.node.set(PDFName.of('Contents'), doc.context.obj([doc.context.register(stream)]));
  }
  return doc.save({ useObjectStreams: false });
}

/**
 * A letterhead form XObject with text, drawn on two pages. Page 1 draws it
 * twice; page 2 once. Each page also has its own body text.
 */
export async function makeFormPdf() {
  const template = await PDFDocument.create();
  const bold = await template.embedFont(StandardFonts.HelveticaBold);
  const header = template.addPage([612, 100]);
  header.drawText('ACME Letterhead', { x: 36, y: 50, size: 24, font: bold, color: rgb(0.1, 0.2, 0.6) });

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [letterhead] = await doc.embedPdf(await template.save());
  const one = doc.addPage([612, 792]);
  one.drawPage(letterhead, { x: 0, y: 692 });
  one.drawPage(letterhead, { x: 0, y: 0 });
  one.drawText('First page body', { x: 72, y: 400, size: 14, font });
  const two = doc.addPage([612, 792]);
  two.drawPage(letterhead, { x: 0, y: 692 });
  two.drawText('Second page body', { x: 72, y: 400, size: 14, font });
  return doc.save({ useObjectStreams: false });
}

/**
 * A PDF whose text is in a font the editor doesn't have: "Calibri", not
 * embedded, its widths 88% of Helvetica's (viewers draw a sans font at
 * those widths). Each line: [text, x, y, size].
 */
export async function makeNarrowFontPdf(lines) {
  const { Font } = await import('@pdf-lib/standard-fonts');
  const helvetica = Font.load('Helvetica');
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const widths = [];
  for (let code = 32; code <= 126; code++) {
    widths.push(Math.round(0.88 * (helvetica.getWidthOfGlyph(WIN_ANSI_NAMES[code - 32]) ?? 556)));
  }
  const font = doc.context.obj({
    Type: 'Font',
    Subtype: 'TrueType',
    BaseFont: 'Calibri',
    FirstChar: 32,
    LastChar: 126,
    Widths: widths,
    Encoding: 'WinAnsiEncoding',
    FontDescriptor: doc.context.obj({
      Type: 'FontDescriptor', FontName: 'Calibri', Flags: 32, FontBBox: [-500, -300, 1200, 1000],
      ItalicAngle: 0, Ascent: 750, Descent: -250, CapHeight: 650, StemV: 80,
    }),
  });
  page.node.setFontDictionary(PDFName.of('F1'), doc.context.register(font));
  const escape = (text) => text.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = lines.map(([text, x, y, size]) => `BT /F1 ${size} Tf ${x} ${y} Td (${escape(text)}) Tj ET`).join('\n');
  page.node.set(PDFName.of('Contents'), doc.context.obj([doc.context.register(doc.context.flateStream(content))]));
  return doc.save({ useObjectStreams: false });
}

/** WinAnsi glyph names of the printable ASCII codes, 32 to 126. */
const WIN_ANSI_NAMES = [
  'space', 'exclam', 'quotedbl', 'numbersign', 'dollar', 'percent', 'ampersand', 'quotesingle', 'parenleft', 'parenright',
  'asterisk', 'plus', 'comma', 'hyphen', 'period', 'slash', 'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven',
  'eight', 'nine', 'colon', 'semicolon', 'less', 'equal', 'greater', 'question', 'at', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H',
  'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'bracketleft', 'backslash',
  'bracketright', 'asciicircum', 'underscore', 'grave', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o',
  'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'braceleft', 'bar', 'braceright', 'asciitilde',
];
