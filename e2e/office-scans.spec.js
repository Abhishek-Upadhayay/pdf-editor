import { expect, test } from '@playwright/test';
import { makeOfficeLetterScan, makeScanPdf, makeSidewaysTableScan } from '../test/image-fixtures.js';
import { darkest, decodedImages, textItems } from '../test/pdf-inspect.js';
import { downloadPdf, openPdf, startEditingText, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

// Phone scans of office documents in Hindi: a dense, justified letter and a
// table scanned sideways. Reading a full page takes a while.
test.setTimeout(180_000);
test.use({ locale: 'en-US' });

const letter = makeOfficeLetterScan();
const table = makeSidewaysTableScan();

async function openScan(page, jpeg) {
  await page.goto('/');
  await openPdf(page, { name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeScanPdf(jpeg)) });
  await waitForThumbnails(page, 1);
  await waitForPageCanvas(page);
}

const imageLine = (page, text) => page.getByRole('button', { name: `Edit text in image: ${text}`, exact: true });
const foundLines = (page) =>
  page.locator('.existing-text.image-text').evaluateAll((buttons) =>
    buttons.map((b) => b.getAttribute('aria-label').replace('Edit text in image: ', '')));
// OCR reads dashes as hyphens.
const asRead = (text) => text.replace(/[–—]/g, '-');

async function replaceWith(page, text) {
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await page.locator('#page-stage').click({ position: { x: 5, y: 5 } });
}

/** A line's letters, between the headline and the baseline, in scan pixels. */
const body = ({ x, end, y, size }) => [x + 4, Math.round(y - 0.55 * size), end - 4, Math.round(y - 0.15 * size)];

test('reads a scanned letter as soon as Edit text is on, and changes a line inside a paragraph', async ({ page }) => {
  const errors = trackErrors(page);
  await openScan(page, letter.jpeg);
  await startEditingText(page);
  await expect(page.locator('#ocr-status')).toContainText('in Hindi', { timeout: 150_000 });

  // Nearly every line is read exactly, justified ones included.
  const found = await foundLines(page);
  const exact = letter.lines.filter(({ text }) => found.includes(asRead(text)));
  expect(exact.length).toBeGreaterThanOrEqual(letter.lines.length - 3);

  // A line in the middle of a dense paragraph.
  const index = letter.lines.findIndex(({ text }) => text.startsWith('सहायक अध्यापक के पदों'));
  const target = letter.lines[index];
  await imageLine(page, asRead(target.text)).click();
  const changed = asRead(target.text).replace('आनलाइन', 'ऑनलाइन');
  await replaceWith(page, changed);

  const { bytes } = await downloadPdf(page);
  // One line of real text, tilted like the scan.
  const [items] = await textItems(bytes);
  expect(items.map((item) => item.str).join('')).toBe(changed);
  const [a, b, , , , y] = items[0].transform;
  expect(Math.abs((Math.atan2(b, a) * 180) / Math.PI)).toBeLessThan(1);
  // The old line's size (11 pt) and baseline; the tilt moves the start of
  // the line by about a point.
  expect(Math.hypot(a, b) / 11).toBeCloseTo(1, 1);
  expect(Math.abs(y - (841.89 - (target.y * 841.89) / letter.height))).toBeLessThan(2.5);
  const [scan] = await decodedImages(bytes);
  // The old words are gone from the picture; the lines just above and
  // below, whose tops and tails reach into its box, are whole.
  expect(darkest(scan, body(target))).toBeGreaterThan(190);
  expect(darkest(scan, body(letter.lines[index - 1]))).toBeLessThan(80);
  expect(darkest(scan, body(letter.lines[index + 1]))).toBeLessThan(80);
  expect(errors).toEqual([]);
});

test('reads a table scanned sideways, one cell at a time', async ({ page }) => {
  await openScan(page, table.jpeg);
  await startEditingText(page);
  await expect(page.locator('#ocr-status')).toContainText('sideways', { timeout: 150_000 });

  // Each cell is a line of its own.
  for (const text of ['हिन्दी', 'अंग्रेजी', 'संस्कृत', 'गणित/विज्ञान', 'सामाजिक विज्ञान']) await expect(imageLine(page, text)).toBeVisible();
  await expect(imageLine(page, 'अनिवार्य योग्यता')).toHaveCount(5);

  await imageLine(page, 'गणित/विज्ञान').click();
  await expect(page.locator('.annotation.is-replacement textarea')).toHaveValue('गणित/विज्ञान');
  await replaceWith(page, 'गणित');

  const { bytes } = await downloadPdf(page);
  const [items] = await textItems(bytes);
  expect(items.map((item) => item.str)).toEqual(['गणित']);
  // It runs down the page, like the rest of the table.
  const [a, b] = items[0].transform;
  expect(Math.round((Math.atan2(b, a) * 180) / Math.PI)).toBe(-90);
  expect(Math.hypot(a, b) / 12).toBeCloseTo(1, 1); // the table's 12 pt

  const [scan] = await decodedImages(bytes);
  const cell = table.cells.find((c) => c.text === 'गणित/विज्ञान');
  const toScanRect = ([x0, y0, x1, y1]) => {
    const [p, q] = [table.toScan(x0, y0), table.toScan(x1, y1)];
    return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
  };
  expect(darkest(scan, toScanRect(body(cell)))).toBeGreaterThan(190);
  // The cell's borders are still there.
  const rowTop = table.rowRules[cell.row];
  const rowBottom = table.rowRules[cell.row + 1];
  const [left, right] = [table.columnRules[cell.column], table.columnRules[cell.column + 1]];
  expect(darkest(scan, toScanRect([left - 2, rowTop + 6, left + 2, rowBottom - 6]))).toBeLessThan(150);
  expect(darkest(scan, toScanRect([right - 2, rowTop + 6, right + 2, rowBottom - 6]))).toBeLessThan(150);
  expect(darkest(scan, toScanRect([left + 6, rowTop - 2, right - 6, rowTop + 2]))).toBeLessThan(150);
  expect(darkest(scan, toScanRect([left + 6, rowBottom - 2, right - 6, rowBottom + 2]))).toBeLessThan(150);
});
