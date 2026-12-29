import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { eraseTextRegions } from '../src/pdf/edit-text.js';
import { removeUnreachableObjects } from '../src/pdf/hygiene.js';
import { regionFromTextItem } from '../src/pdf/text-layout.js';
import { decodedStreams, textItems } from './pdf-inspect.js';
import { makeContentPdf, makeFormPdf } from './text-fixtures.js';

/**
 * Erases the PDF.js items matching `pick` on page `index`, saves, and
 * returns the text items of every page before and after.
 */
async function erase(bytes, pick, index = 0) {
  const before = await textItems(bytes);
  const regions = before[index].filter(pick).map(regionFromTextItem);
  expect(regions.length).toBeGreaterThan(0);
  const doc = await PDFDocument.load(bytes);
  const removed = eraseTextRegions(doc, doc.getPage(index), regions);
  // As the exporter does: the replaced content streams are no longer used.
  await doc.flush();
  removeUnreachableObjects(doc);
  const out = await doc.save();
  return { before, after: await textItems(out), out, removed };
}

const strings = (items) => items.map((i) => i.str);
const round = (t) => t.map((v) => Math.round(v * 1000) / 1000);

/** Every item of `after` is unchanged from `before`, position included. */
function expectUnmoved(before, after) {
  for (const item of after) {
    const match = before.find((b) => b.str === item.str);
    expect(match, `"${item.str}" existed before`).toBeTruthy();
    expect(round(item.transform)).toEqual(round(match.transform));
  }
}

async function fileHasBytes(bytes, text) {
  const hex = Buffer.from(text, 'latin1').toString('hex').toUpperCase();
  return (await decodedStreams(bytes)).some((s) => s.includes(`(${text}`) || s.toUpperCase().includes(hex));
}

describe('eraseTextRegions', () => {
  it('removes a line from the file and leaves the rest where it was', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([612, 792]);
    page.drawText('Keep this line', { x: 72, y: 700, size: 12, font });
    page.drawText('Secret amount 5000', { x: 72, y: 680, size: 12, font });
    page.drawText('Keep this too', { x: 72, y: 660, size: 12, font });
    const bytes = await doc.save();

    const { before, after, out, removed } = await erase(bytes, (i) => i.str.startsWith('Secret'));
    expect(removed).toBe('Secret amount 5000'.length);
    expect(strings(after[0])).toEqual(['Keep this line', 'Keep this too']);
    expectUnmoved(before[0], after[0]);
    expect(await fileHasBytes(bytes, 'Secret')).toBe(true); // the check works
    expect(await fileHasBytes(out, 'Secret')).toBe(false);
    expect(await fileHasBytes(out, '5000')).toBe(false);
  });

  it('removes one item from the middle of a TJ array without moving what follows', async () => {
    const content = 'BT /F1 12 Tf 72 700 Td [(Name:) -3000 (Ada) -3000 (Lovelace)] TJ ( after) Tj ET';
    const bytes = await makeContentPdf({ content });
    const { before, after } = await erase(bytes, (i) => i.str === 'Ada');
    expect(strings(before[0])).toEqual(['Name:', 'Ada', 'Lovelace after']);
    expect(strings(after[0])).toEqual(['Name:', 'Lovelace after']);
    expectUnmoved(before[0], after[0]);
  });

  it('keeps spacing operators working when removing text drawn with quote operators', async () => {
    const content = "BT /F1 12 Tf 14 TL 72 700 Td (one) Tj (two) ' 4 1 (three four) \" (five) ' ET";
    const bytes = await makeContentPdf({ content });
    const { before, after } = await erase(bytes, (i) => ['two', 'three'].includes(i.str));
    // The wide word spacing makes PDF.js report "three" and "four" separately.
    expect(strings(before[0])).toEqual(['one', 'two', 'three', 'four', 'five']);
    expect(strings(after[0])).toEqual(['one', 'four', 'five']);
    expectUnmoved(before[0], after[0]);
  });

  it('erases text in composite fonts', async () => {
    const bytes = await makeContentPdf({
      fonts: { F1: 'ttf' },
      content: ({ hex }) =>
        `BT /F1 14 Tf 72 700 Td ${hex('F1', 'Héllo wörld')} Tj 0 -20 Td ${hex('F1', 'Stays put')} Tj ET`,
    });
    const { before, after } = await erase(bytes, (i) => i.str === 'Héllo wörld');
    expect(strings(after[0])).toEqual(['Stays put']);
    expectUnmoved(before[0], after[0]);
  });

  it('erases several regions at once', async () => {
    const content = 'BT /F1 12 Tf 72 700 Td (A1) Tj 0 -20 Td (B2) Tj 0 -20 Td (C3) Tj ET';
    const { after } = await erase(await makeContentPdf({ content }), (i) => i.str !== 'B2');
    expect(strings(after[0])).toEqual(['B2']);
  });

  it('edits a form for one use only, leaving other uses and pages alone', async () => {
    const bytes = await makeFormPdf();
    // Page 1 draws the letterhead at the top and the bottom; erase the top one.
    const { before, after, out } = await erase(bytes, (i) => i.str === 'ACME Letterhead' && i.transform[5] > 600);
    expect(strings(before[0]).filter((s) => s === 'ACME Letterhead')).toHaveLength(2);
    expect(strings(after[0])).toEqual(['ACME Letterhead', 'First page body']);
    expect(after[0][0].transform[5]).toBeLessThan(100); // the bottom copy is left
    expect(strings(after[1])).toEqual(strings(before[1]));
    expectUnmoved(before[1], after[1]);
    // The result is still a valid document for both libraries.
    await expect(PDFDocument.load(out)).resolves.toBeTruthy();
  });

  it('returns 0 and changes nothing when the region holds no text', async () => {
    const bytes = await makeContentPdf({ content: 'BT /F1 12 Tf 72 700 Td (Only) Tj ET' });
    const doc = await PDFDocument.load(bytes);
    const empty = { origin: [300, 300], direction: [1, 0], up: [0, 1], length: 50, size: 12 };
    expect(eraseTextRegions(doc, doc.getPage(0), [empty])).toBe(0);
  });
});
