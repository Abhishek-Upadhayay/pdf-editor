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
