import { expect, test } from '@playwright/test';
import { SCAN, SCAN_LINES, scanLineOnPage } from '../test/image-fixtures.js';
import { darkest, decodedImages, fileContainsText, textItems } from '../test/pdf-inspect.js';
import {
  downloadPdf,
  existingText,
  files,
  openPdf,
  startEditingText,
  trackErrors,
  waitForPageCanvas,
  waitForThumbnails,
} from './helpers.js';

// Reading text with OCR takes a few seconds in a headless browser.
test.setTimeout(90_000);

async function open(page, file, pageCount = 1) {
  await page.goto('/');
  await openPdf(page, await file());
  await waitForThumbnails(page, pageCount);
  await waitForPageCanvas(page);
}

const imageLine = (page, text) => page.getByRole('button', { name: `Edit text: ${text}`, exact: true });

/** Scanned pages are read as soon as Edit text is on. */
async function waitForImageText(page) {
  await expect(page.locator('.existing-text.image-text').first()).toBeVisible({ timeout: 60_000 });
}

async function replaceAll(page, text) {
  const input = page.locator('.annotation.is-replacement textarea');
  await expect(input).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await page.locator('#page-stage').click({ position: { x: 5, y: 5 } }); // deselect
}

/** Pixel rectangle of a scan line, from the top of its capitals to below the baseline. */
const lineRect = ({ x, y, size }, text) => [x, Math.round(y - 0.75 * size), x + Math.round(0.5 * size * text.length), y + Math.round(0.2 * size)];

test('reads text in a scanned page and changes it in the picture', async ({ page }) => {
  const errors = trackErrors(page);
  await open(page, files.scan);
  await startEditingText(page);
  // No button to press: a scanned page is prepared right away, and the
  // wording is about editing, not how the page is read.
  await expect(page.locator('#ocr-status')).toHaveText('Preparing page for editing…');
  await waitForImageText(page);
  await expect(page.locator('#ocr-status')).toHaveText('Ready to edit. Click any text on the page to change it.');
  await expect(page.getByRole('region', { name: 'Page text' })).not.toContainText(/OCR|image|detect|scan|Hindi|English|found \d/i);
  for (const { text } of SCAN_LINES) await expect(imageLine(page, text)).toBeVisible();

  await imageLine(page, 'Total due: 1,250.00').click();
  await expect(page.locator('.annotation.is-replacement textarea')).toHaveValue('Total due: 1,250.00');
  await replaceAll(page, 'Total due: 980.00');
  // The edited line is no longer offered; the others still are.
  await expect(imageLine(page, 'Total due: 1,250.00')).toHaveCount(0);
  await expect(imageLine(page, 'INVOICE 2024-117')).toBeVisible();

  const { bytes } = await downloadPdf(page);
  // The new words are real text, on the old baseline.
  const [items] = await textItems(bytes);
  expect(items.map((i) => i.str)).toEqual(['Total due: 980.00']);
  const original = scanLineOnPage(SCAN_LINES[1]);
  expect(items[0].transform[4]).toBeCloseTo(original.x, -0.5);
  expect(items[0].transform[5]).toBeCloseTo(original.y, -0.5);
  // The picture no longer shows the old words, and the rest is untouched.
  const [scan] = await decodedImages(bytes);
  expect([scan.width, scan.height]).toEqual([SCAN.width, SCAN.height]);
  expect(darkest(scan, lineRect(SCAN_LINES[1], 'Total due: 1,250.00'))).toBeGreaterThan(200);
  expect(darkest(scan, lineRect(SCAN_LINES[0], 'INVOICE 2024-117'))).toBeLessThan(80);
  expect(darkest(scan, lineRect(SCAN_LINES[2], 'Thank you for your business'))).toBeLessThan(80);
  expect(errors).toEqual([]);
});

test('edits a scanned page with a text layer without running OCR', async ({ page }) => {
  await open(page, files.searchableScan);
  await startEditingText(page);
  await existingText(page, 'Total due: 1,250.00').click();
  await replaceAll(page, 'Total due: 0.00');

  const { bytes } = await downloadPdf(page);
  const [items] = await textItems(bytes);
  // The invisible text is updated too, so searching finds the new words.
  expect(items.map((i) => i.str)).toEqual(['INVOICE 2024-117', 'Thank you for your business', 'Total due: 0.00']);
  expect(await fileContainsText(bytes, 'Total due: 1,250.00')).toBe(false);
  const [scan] = await decodedImages(bytes);
  expect(darkest(scan, lineRect(SCAN_LINES[1], 'Total due: 1,250.00'))).toBeGreaterThan(200);
  expect(darkest(scan, lineRect(SCAN_LINES[0], 'INVOICE 2024-117'))).toBeLessThan(80);
});

test('restoring an edit puts the original picture back', async ({ page }) => {
  await open(page, files.scan);
  await startEditingText(page);
  await waitForImageText(page);
  await imageLine(page, 'INVOICE 2024-117').click();
  await page.keyboard.type(' (copy)');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Restore original' }).click();
  await expect(imageLine(page, 'INVOICE 2024-117')).toBeVisible();

  const { bytes } = await downloadPdf(page);
  expect(await textItems(bytes)).toEqual([[]]);
  const [scan] = await decodedImages(bytes);
  // The untouched original JPEG is back.
  expect(scan.filter).toBe('/DCTDecode');
  expect(darkest(scan, lineRect(SCAN_LINES[0], 'INVOICE 2024-117'))).toBeLessThan(80);
});

test('the page text panel shows only on scanned pages, while editing text', async ({ page }) => {
  await open(page, files.letter, 4);
  const panel = page.getByRole('region', { name: 'Page text' });
  await startEditingText(page);
  await expect(panel).toBeHidden(); // the sample letter's text is real text

  await open(page, files.scan);
  await expect(panel).toBeHidden();
  await startEditingText(page);
  await expect(panel).toBeVisible();
  await waitForImageText(page);
  // Preparing again, from Options.
  await panel.getByText('Options').click();
  await panel.getByRole('button', { name: 'Prepare page again' }).click();
  await expect(page.locator('#ocr-status')).toHaveText('Ready to edit. Click any text on the page to change it.', { timeout: 60_000 });
});
