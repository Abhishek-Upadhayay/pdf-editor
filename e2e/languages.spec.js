import { expect, test } from '@playwright/test';
import { HINDI_SCAN_LINES, SCAN } from '../test/image-fixtures.js';
import { darkest, decodedImages, textLines } from '../test/pdf-inspect.js';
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
test.setTimeout(120_000);
// The automatic language choice also tries the browser's languages; keep them fixed.
test.use({ locale: 'en-US' });

async function open(page, file, pageCount = 1) {
  await page.goto('/');
  await openPdf(page, await file());
  await waitForThumbnails(page, pageCount);
  await waitForPageCanvas(page);
}

/** The language setting, in the page text panel's Options. */
async function openLanguages(page) {
  await page.getByRole('region', { name: 'Page text' }).getByText('Options').click();
  await page.getByRole('button', { name: /Document language/ }).click();
}

const imageLine = (page, text) => page.getByRole('button', { name: `Edit text: ${text}`, exact: true });

/** Scanned pages are read as soon as Edit text is on. */
async function readImages(page) {
  await expect(page.locator('.existing-text.image-text').first()).toBeVisible({ timeout: 90_000 });
}

/** Pixel rectangle of a scan line, from the top of its marks to below the baseline. */
const lineRect = ({ x, y, size }, width) => [x, Math.round(y - 0.95 * size), x + width, y + Math.round(0.3 * size)];

/** Lines of text added to the page (not part of the sample's own text). */
const lines = async (bytes) => (await textLines(bytes)).map((l) => l.text);

test('reads a scanned Hindi page automatically and edits it in Hindi', async ({ page }) => {
  const errors = trackErrors(page);
  await open(page, files.hindiScan);
  await startEditingText(page);
  await expect(page.locator('#ocr-languages-label')).toHaveText('Automatic');
  await readImages(page);

  // Every line is found, in Hindi with its English digits.
  for (const { text } of HINDI_SCAN_LINES) await expect(imageLine(page, text)).toBeVisible();
  await expect(page.locator('#ocr-status')).toHaveAttribute('data-languages', 'eng+hin');

  await imageLine(page, 'कुल देय राशि: 1,250 रुपये').click();
  const input = page.locator('.annotation.is-replacement textarea');
  await expect(input).toHaveValue('कुल देय राशि: 1,250 रुपये');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('कुल देय राशि: 980 रुपये (भुगतान हो गया)');
  await page.keyboard.press('Escape');
  await page.locator('#page-stage').click({ position: { x: 5, y: 5 } });

  const { bytes } = await downloadPdf(page);
  // The new words are real, searchable text in the PDF, exactly as typed.
  expect(await lines(bytes)).toEqual(['कुल देय राशि: 980 रुपये (भुगतान हो गया)']);
  // The old words are gone from the picture; the other lines are untouched.
  const [scan] = await decodedImages(bytes);
  expect([scan.width, scan.height]).toEqual([SCAN.width, SCAN.height]);
  expect(darkest(scan, lineRect(HINDI_SCAN_LINES[1], 560))).toBeGreaterThan(200);
  expect(darkest(scan, lineRect(HINDI_SCAN_LINES[0], 300))).toBeLessThan(80);
  expect(darkest(scan, lineRect(HINDI_SCAN_LINES[2], 500))).toBeLessThan(80);
  expect(errors).toEqual([]);
});

test('reads a page in the languages you choose', async ({ page }) => {
  await open(page, files.hindiScan);
  await startEditingText(page);
  await openLanguages(page);
  const dialog = page.getByRole('dialog', { name: 'Document language' });
  await expect(dialog).toBeVisible();

  // Searching narrows the list; ticking a language switches to "Choose".
  await dialog.getByRole('searchbox', { name: 'Search languages' }).fill('hin');
  await dialog.getByRole('checkbox', { name: /Hindi/ }).check();
  await expect(dialog.getByRole('radio', { name: /Choose languages/ })).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Remove Hindi' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Read text' }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator('#ocr-languages-label')).toContainText('Hindi');
  // Applying reads the page right away.
  await expect(imageLine(page, 'आपके व्यवसाय के लिए धन्यवाद')).toBeVisible({ timeout: 90_000 });

  // The choice is remembered for next time.
  await page.reload();
  await openPdf(page, await files.hindiScan());
  await waitForThumbnails(page, 1);
  await startEditingText(page);
  await expect(page.locator('#ocr-languages-label')).toContainText('Hindi');
});

test('lists every installed language', async ({ page }) => {
  await open(page, files.hindiScan);
  await startEditingText(page);
  await openLanguages(page);
  const dialog = page.getByRole('dialog', { name: 'Document language' });
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.getByRole('checkbox').count()).toBeGreaterThanOrEqual(100);
  for (const name of ['Hindi', 'Bengali', 'Tamil', 'Telugu', 'Urdu', 'Arabic', 'Chinese (Simplified)', 'Japanese', 'Russian', 'Spanish']) {
    await expect(dialog.getByRole('checkbox', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) })).toHaveCount(1);
  }
  // English, the browser's language, is ticked to start with. At most three
  // languages at a time.
  await expect(dialog.getByRole('checkbox', { name: /^English/ })).toBeChecked();
  await dialog.getByRole('checkbox', { name: /^Hindi/ }).check();
  await dialog.getByRole('checkbox', { name: /^Bengali/ }).check();
  await expect(dialog.getByRole('checkbox', { name: /^Tamil/ })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Remove English' }).click();
  await expect(dialog.getByRole('checkbox', { name: /^Tamil/ })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#ocr-languages-label')).toHaveText('Automatic');
});

test('types new text in Hindi, Arabic and Chinese', async ({ page }) => {
  const errors = trackErrors(page);
  await open(page, files.letter, 4);
  let count = 0;
  const add = async (text) => {
    await page.getByRole('button', { name: 'Add text' }).click();
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
    // Each a few lines below the last: Shift+Down moves 10 pt.
    for (let i = 0; i < count * 4; i++) await page.keyboard.press('Shift+ArrowDown');
    count += 1;
    await page.locator('#page-stage').click({ position: { x: 5, y: 5 } });
  };
  await add('नमस्ते दुनिया');
  await add('مرحبا بالعالم');
  await add('你好，世界');
  await expect(page.locator('#text-warning')).toBeHidden();

  const { bytes } = await downloadPdf(page);
  const found = await lines(bytes);
  expect(found).toContain('नमस्ते दुनिया');
  expect(found).toContain('你好，世界');
  // PDF.js reads right-to-left words in display order.
  expect(found.some((line) => line.split(' ').sort().join(' ') === ['مرحبا', 'بالعالم'].sort().join(' '))).toBe(true);
  expect(errors).toEqual([]);
});

test('adds words to a line of a Hindi scan saved as PNG', async ({ page }) => {
  // A lossless scan, unlike the JPEG one above.
  const { makeScannedPdf } = await import('../test/image-fixtures.js');
  const buffer = Buffer.from(await makeScannedPdf({ format: 'png', lines: HINDI_SCAN_LINES, script: 'hindi' }));
  await page.goto('/');
  await openPdf(page, { name: 'hindi.pdf', mimeType: 'application/pdf', buffer });
  await waitForThumbnails(page, 1);
  await startEditingText(page);
  await readImages(page);
  await imageLine(page, 'चालान संख्या 117').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' (प्रति)');
  await page.keyboard.press('Escape');

  const { bytes } = await downloadPdf(page);
  expect(await lines(bytes)).toEqual(['चालान संख्या 117 (प्रति)']);
  // The old line is gone from the picture; the next one is still there.
  const [scan] = await decodedImages(bytes);
  expect(darkest(scan, lineRect(HINDI_SCAN_LINES[0], 420))).toBeGreaterThan(200);
  expect(darkest(scan, lineRect(HINDI_SCAN_LINES[1], 300))).toBeLessThan(80);
});

test('existing text in any script can be clicked when Edit text is on', async ({ page }) => {
  await open(page, files.letter, 4);
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.keyboard.type('मूल पाठ');
  await page.keyboard.press('Escape');
  const { name, bytes } = await downloadPdf(page);

  // Open the downloaded file: the Hindi is now part of the PDF.
  await openPdf(page, { name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await waitForThumbnails(page, 4);
  await startEditingText(page);
  await existingText(page, 'मूल पाठ').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('नया पाठ');
  await page.keyboard.press('Escape');
  const second = await downloadPdf(page);
  const found = await lines(second.bytes);
  expect(found).toContain('नया पाठ');
  expect(found).not.toContain('मूल पाठ');
});
