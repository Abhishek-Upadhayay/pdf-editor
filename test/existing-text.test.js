import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { editableItems, mergeMonospacedWords, textItemBox } from '../src/ui/existing-text.js';
import { openWithPdfjs } from './pdf-inspect.js';

async function contentOf(draw) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  await draw(doc, page);
  const pdf = await openWithPdfjs(await doc.save());
  const content = await (await pdf.getPage(1)).getTextContent();
  await pdf.loadingTask.destroy();
  return content;
}

describe('editableItems', () => {
  it('joins monospaced words back into lines', async () => {
    const content = await contentOf(async (doc, page) => {
      const courier = await doc.embedFont(StandardFonts.Courier);
      page.drawText('int main(void) { return 0; }', { x: 72, y: 700, size: 12, font: courier });
      page.drawText('second line', { x: 72, y: 680, size: 12, font: courier });
    });
    // PDF.js splits them at every space...
    expect(content.items.filter((i) => i.str.trim()).length).toBeGreaterThan(2);
    // ...and they come back whole, as wide as the line.
    const items = editableItems(content);
    expect(items.map((i) => i.str)).toEqual(['int main(void) { return 0; }', 'second line']);
    expect(items[0].width).toBeCloseTo(28 * 0.6 * 12, 3);
  });

  it('leaves proportional text and separate columns alone', async () => {
    const content = await contentOf(async (doc, page) => {
      const helvetica = await doc.embedFont(StandardFonts.Helvetica);
      const courier = await doc.embedFont(StandardFonts.Courier);
      page.drawText('Name', { x: 72, y: 700, size: 12, font: helvetica });
      page.drawText('Amount', { x: 100, y: 700, size: 12, font: helvetica });
      page.drawText('A', { x: 72, y: 650, size: 12, font: courier });
      page.drawText('B', { x: 200, y: 650, size: 12, font: courier }); // a table column away
    });
    expect(editableItems(content).map((i) => i.str)).toEqual(['Name', 'Amount', 'A', 'B']);
  });

  it('does not join words on different lines or in different fonts', () => {
    const styles = { mono: { fontFamily: 'monospace' }, other: { fontFamily: 'monospace' } };
    const item = (str, x, y, fontName = 'mono') => ({ str, transform: [10, 0, 0, 10, x, y], width: str.length * 6, fontName });
    const merged = mergeMonospacedWords([item('ab', 0, 0), item('cd', 18, 0), item('ef', 36, -12), item('gh', 54, -12, 'other')], styles);
    expect(merged.map((i) => i.str)).toEqual(['ab cd', 'ef', 'gh']);
  });
});

describe('textItemBox', () => {
  const viewport = {
    // 2× scale, y flipped, as PDF.js viewports for an unrotated letter page.
    convertToViewportPoint: (x, y) => [x * 2, (792 - y) * 2],
  };

  it('covers the text from ascent to descent', () => {
    const item = { transform: [10, 0, 0, 10, 100, 700], width: 50 };
    const box = textItemBox(item, { ascent: 0.9, descent: -0.2 }, viewport);
    expect(box.left).toBeCloseTo(200);
    expect(box.top).toBeCloseTo((792 - 709) * 2);
    expect(box.width).toBeCloseTo(100);
    expect(box.height).toBeCloseTo(22);
    expect(box.rotation).toBeCloseTo(0);
  });

  it('turns with text that reads upwards', () => {
    const item = { transform: [0, 10, -10, 0, 300, 300], width: 40 };
    const box = textItemBox(item, null, viewport);
    expect(box.rotation).toBeCloseTo(-90);
    expect(box.width).toBeCloseTo(80);
  });
});
