import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { expect, test } from '@playwright/test';
import { makeOfficeLetterScan, makeScanPdf, makeStyledScanPdf } from '../test/image-fixtures.js';
import { textItems, textLines } from '../test/pdf-inspect.js';
import { makeNarrowFontPdf } from '../test/text-fixtures.js';
import { downloadPdf, existingText, openPdf, startEditingText, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

// Preparing scanned pages takes a while.
test.setTimeout(180_000);
test.use({ locale: 'en-US' });

async function open(page, name, bytes) {
  await page.goto('/');
  await openPdf(page, { name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await waitForThumbnails(page, 1);
  await waitForPageCanvas(page);
}

const ready = (page) => expect(page.locator('#ocr-status')).toContainText('Ready to edit', { timeout: 150_000 });
const box = (page) => page.locator('.annotation.is-editing textarea');

/** Base font names of the fonts in a PDF. */
async function fontNames(bytes) {
  const doc = await PDFDocument.load(bytes);
  const names = new Set();
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict && object.lookup(PDFName.of('Type'))?.toString() === '/Font') {
      names.add(object.lookup(PDFName.of('BaseFont'))?.toString().replace(/^\/([A-Z]{6}\+)?/, ''));
    }
  }
  return [...names];
}

async function replaceWith(page, text) {
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await page.locator('#page-stage').click({ position: { x: 5, y: 5 } });
}

test('changed lines of a scan keep the look of the print: family, bold, italic', async ({ page }) => {
  const errors = trackErrors(page);
  const lines = [
    { text: 'Annual Report of the Education Department', x: 150, y: 250, size: 44, family: 'serif', bold: true },
    { text: 'The department opened twelve new schools this year', x: 150, y: 400, size: 34, family: 'serif' },
    { text: 'Prepared by the district office in Lucknow', x: 150, y: 520, size: 34, family: 'serif', italic: true },
  ];
  await open(page, 'report.pdf', await makeStyledScanPdf(lines));
  await startEditingText(page);
  await ready(page);

  const check = async (text, { family, bold, italic }) => {
    await existingText(page, text).click();
    await expect(page.locator('#input-font-family')).toHaveValue(family);
    await expect(page.locator('#btn-bold')).toHaveAttribute('aria-pressed', String(bold));
    await expect(page.locator('#btn-italic')).toHaveAttribute('aria-pressed', String(italic));
  };
  await check(lines[0].text, { family: 'serif', bold: true, italic: false });
  await replaceWith(page, 'Annual Report of the Health Department');
  await check(lines[1].text, { family: 'serif', bold: false, italic: false });
  await replaceWith(page, 'The department opened nine new schools this year');
  await check(lines[2].text, { family: 'serif', bold: false, italic: true });
  await page.keyboard.press('Escape');

  const { bytes } = await downloadPdf(page);
  const fonts = await fontNames(bytes);
  expect(fonts).toContain('Times-Bold');
  expect(fonts).toContain('Times-Roman');
  // Tinos has the print's widths: the new words start where the old ones did.
  const [items] = await textItems(bytes);
  const heading = items.find((i) => i.str.startsWith('Annual'));
  expect(heading.transform[4]).toBeCloseTo((150 * 612) / 1275, -0.5);
  expect(errors).toEqual([]);
});

test('a changed line of a justified Hindi letter is bold where the print is, and still spans the line', async ({ page }) => {
  const letter = makeOfficeLetterScan();
  await open(page, 'letter.pdf', await makeScanPdf(letter.jpeg));
  await startEditingText(page);
  await ready(page);

  // Until the page is drawn again without it, the old line is covered, so
  // the old and the new text never show on top of each other.
  await page.evaluate(() => {
    window.maskColors = [];
    new MutationObserver(() => {
      const masked = document.querySelector('.annotation.is-masking');
      if (masked) window.maskColors.push(masked.style.backgroundColor);
    }).observe(document.querySelector('#page-stage'), { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  });

  // The bold subject line, and a regular one.
  const subject = letter.lines.find((l) => l.text.startsWith('विषय'));
  await page.getByRole('button', { name: /^Edit text: विषय/ }).click();
  await expect(page.locator('#btn-bold')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.annotation.is-masking')).toHaveCount(0);
  const colors = await page.evaluate(() => window.maskColors);
  expect(colors.length).toBeGreaterThan(0);
  // The letter's paper, #fbfbf8 before scanning.
  const [r, g, b] = colors[0].match(/\d+/g).map(Number);
  expect(Math.min(r, g, b)).toBeGreaterThan(235);
  // The subject is spread to end at the right margin, as the paragraphs
  // are, if only a little: changed, it still does.
  const subjectText = await box(page).inputValue();
  expect(subjectText).toContain('जूनियर');
  await replaceWith(page, subjectText.replace('जूनियर', 'सीनियर'));

  const index = letter.lines.findIndex(({ text }) => text.startsWith('सहायक अध्यापक के पदों'));
  const target = letter.lines[index];
  await page.getByRole('button', { name: /^Edit text: सहायक अध्यापक के पदों/ }).click();
  await expect(page.locator('#btn-bold')).toHaveAttribute('aria-pressed', 'false');
  const value = await box(page).inputValue();
  await replaceWith(page, value.replace('आनलाइन', 'ऑनलाइन'));

  const { bytes } = await downloadPdf(page);
  const lines = await textLines(bytes);
  const toPoints = (px) => (px * 595.28) / letter.width;
  // From the left margin to the right one, like the lines around it.
  const [line] = lines.filter((l) => l.text.includes('ऑनलाइन'));
  expect(Math.abs(line.left - toPoints(target.x))).toBeLessThan(3);
  expect(Math.abs(line.right - toPoints(target.end))).toBeLessThan(4);
  const [subjectLine] = lines.filter((l) => l.text.includes('सीनियर'));
  expect(Math.abs(subjectLine.left - toPoints(subject.x))).toBeLessThan(3);
  expect(Math.abs(subjectLine.right - toPoints(subject.end))).toBeLessThan(4);
});

test('existing text in a font the editor lacks is drawn as wide as before, on screen and in the PDF', async ({ page }) => {
  await open(page, 'narrow.pdf', await makeNarrowFontPdf([['Invoice 1234 for March', 72, 700, 20]]));
  await startEditingText(page);
  const [original] = (await textItems(await makeNarrowFontPdf([['Invoice 1234 for March', 72, 700, 20]])))[0];
  await existingText(page, 'Invoice 1234 for March').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Invoice 9876 for March');
  // On screen: as wide as the original, at this zoom.
  const scale = await page.evaluate(() => {
    const canvas = document.querySelector('#page-stage canvas');
    return canvas.getBoundingClientRect().width / 612;
  });
  const shown = await page.locator('.annotation.is-editing').evaluate((el) => el.getBoundingClientRect().width);
  await page.keyboard.press('Escape');
  await page.locator('#page-stage').click({ position: { x: 5, y: 5 } });

  const { bytes } = await downloadPdf(page);
  const [items] = await textItems(bytes);
  const edited = items.find((i) => i.str.includes('9876'));
  expect(edited.width).toBeCloseTo(original.width, 0);
  // The text box is a little wider than its text (room for the caret).
  expect(shown / scale).toBeGreaterThan(original.width - 1);
  expect(shown / scale).toBeLessThan(original.width + 12);
});
