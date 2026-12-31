import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildPdf } from '../src/pdf/export.js';
import { justifiedSpacing } from '../src/text.js';
import { layoutAnnotationText, layoutText } from '../src/text/layout.js';
import { matchExistingText } from '../src/text/match.js';
import { fontsAvailable, testFonts } from './font-helpers.js';
import { makeLabelledPdf } from './fixtures.js';
import { textLines } from './pdf-inspect.js';

describe('justified spacing', () => {
  it('spreads the missing width over the spaces', () => {
    // 10 em of text, 2 spaces, to span 12 em at 10 pt: 1 em more per space.
    expect(justifiedSpacing(10, 2, { fontSize: 10, fitWidth: 120 })).toBeCloseTo(1);
    // Narrowed glyphs: 12 em at 0.8 to span 15 em.
    expect(justifiedSpacing(12, 2, { fontSize: 10, scaleX: 0.8, fitWidth: 120 })).toBeCloseTo(1.5);
  });

  it('squeezes the spaces of a line only a little too long, a little', () => {
    // 12.06 em to span 12 em: 0.03 em less per space.
    expect(justifiedSpacing(12.06, 2, { fontSize: 10, fitWidth: 120 })).toBeCloseTo(-0.03);
  });

  it('leaves lines alone that are too long, much too short, or have no spaces', () => {
    expect(justifiedSpacing(13, 2, { fontSize: 10, fitWidth: 120 })).toBe(0);
    expect(justifiedSpacing(5, 2, { fontSize: 10, fitWidth: 120 })).toBe(0);
    expect(justifiedSpacing(10, 0, { fontSize: 10, fitWidth: 120 })).toBe(0);
    expect(justifiedSpacing(10, 2, { fontSize: 10, fitWidth: null })).toBe(0);
  });
});

describe.runIf(fontsAvailable)('matching the width of existing text', () => {
  const fonts = testFonts();
  const widthOf = async (text, font = 'Helvetica') => (await layoutText(text, font, fonts)).lines[0].width;

  it('narrows text to the width the original font drew it', async () => {
    const text = 'Invoice 1234 for March';
    const own = (await widthOf(text.replace(/ /g, ''))) * 20;
    const { scaleX, fitWidth } = await matchExistingText({ text, font: 'Helvetica', size: 20, glyphWidth: 0.88 * own, length: 0.88 * (await widthOf(text)) * 20 }, fonts);
    expect(scaleX).toBeCloseTo(0.88, 2);
    expect(fitWidth).toBe(null);
  });

  it('keeps the width of the same font, and sees justified lines', async () => {
    const text = 'one two three four';
    const own = (await widthOf(text.replace(/ /g, ''))) * 12;
    const natural = (await widthOf(text)) * 12;
    expect(await matchExistingText({ text, font: 'Helvetica', size: 12, glyphWidth: own, length: natural }, fonts)).toEqual({ scaleX: 1, fitWidth: null, wordSpacing: 0 });
    const wide = natural + 3 * 0.5 * 12;
    expect((await matchExistingText({ text, font: 'Helvetica', size: 12, glyphWidth: own, length: wide }, fonts)).fitWidth).toBeCloseTo(wide);
  });

  it('keeps the gaps of a line whose font has wider spaces', async () => {
    const text = 'one two three four';
    const own = (await widthOf(text.replace(/ /g, ''))) * 12;
    const natural = (await widthOf(text)) * 12;
    // The original's spaces are 0.06 em wider than Helvetica's, and that's all.
    const spaceWidth = 3 * (0.278 + 0.06) * 12;
    const length = natural + 3 * 0.06 * 12;
    const look = await matchExistingText({ text, font: 'Helvetica', size: 12, glyphWidth: own, spaceWidth, spaces: 3, length }, fonts);
    expect(look.fitWidth).toBe(null);
    expect(look.wordSpacing).toBeCloseTo(0.06, 3);
  });

  it('sees a line spread a little wider than its own font spaces it as justified', async () => {
    const text = 'one two three four';
    const own = (await widthOf(text.replace(/ /g, ''))) * 12;
    const natural = (await widthOf(text)) * 12;
    const length = natural + 3 * 0.05 * 12;
    const look = await matchExistingText({ text, font: 'Helvetica', size: 12, glyphWidth: own, spaceWidth: 3 * 0.278 * 12, spaces: 3, length }, fonts);
    expect(look.fitWidth).toBeCloseTo(length);
    expect(look.wordSpacing).toBe(0);
  });

  it('lays out a text box with its own word spacing', async () => {
    const annotation = { text: 'one two three four', font: 'Helvetica', fontSize: 12 };
    const natural = (await layoutAnnotationText(annotation, fonts)).lines[0].width;
    const spaced = await layoutAnnotationText({ ...annotation, wordSpacing: 0.1 }, fonts);
    expect(spaced.wordSpacing).toBe(0.1);
    expect(spaced.lines[0].width).toBeCloseTo(natural + 3 * 0.1, 5);
  });

  it('lays out a justified text box to span its width', async () => {
    // 7.36 em of Times: 88 pt at 12 pt, to span 100.
    const annotation = { text: 'one two three four', font: 'Times-Roman', fontSize: 12, fitWidth: 100 };
    const layout = await layoutAnnotationText(annotation, fonts);
    expect(layout.wordSpacing).toBeGreaterThan(0);
    expect(layout.lines[0].width * 12).toBeCloseTo(100, 3);
    // Two lines: no justification.
    expect((await layoutAnnotationText({ ...annotation, text: 'one two\nthree four' }, fonts)).wordSpacing).toBe(0);
  });

  it('draws narrowed and justified text in the PDF as on screen', async () => {
    const sources = new Map([['a', { id: 'a', name: 'a.pdf', pdflibDoc: await PDFDocument.load(await makeLabelledPdf({ pages: 1 })) }]]);
    const text = (props) => ({ id: 't', type: 'text', x: 72, y: 600, rotation: 0, fontSize: 20, color: '#000000', font: 'Helvetica', text: 'Invoice 1234 for March', ...props });
    const lineOf = async (annotation) => {
      const { bytes } = await buildPdf({ pages: [{ sourceId: 'a', sourceIndex: 0, rotation: 0, annotations: [annotation] }], sources, fonts });
      return (await textLines(bytes)).find((l) => l.text.includes('Invoice'));
    };
    const plain = await lineOf(text());
    const narrow = await lineOf(text({ scaleX: 0.88 }));
    expect(narrow.right - narrow.left).toBeCloseTo(0.88 * (plain.right - plain.left), 0);
    expect(narrow.left).toBeCloseTo(plain.left, 1);
    const justified = await lineOf(text({ fitWidth: 260 }));
    expect(justified.right - justified.left).toBeCloseTo(260, 0);
    // Three spaces, 0.2 em wider each at 20 pt.
    const spaced = await lineOf(text({ wordSpacing: 0.2 }));
    expect(spaced.right - spaced.left).toBeCloseTo(plain.right - plain.left + 3 * 0.2 * 20, 0);
  });
});
