import { expect, test } from '@playwright/test';
import { textLines } from '../test/pdf-inspect.js';
import { downloadPdf, files, openPdf, startEditingText, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

// Reading the scan with OCR takes a few seconds in a headless browser.
test.setTimeout(120_000);
test.use({ locale: 'en-US' });

const suggestions = (page) => page.getByRole('listbox', { name: 'Hindi spellings' });
const option = (page, text) => suggestions(page).getByRole('option', { name: text, exact: true });
const box = (page) => page.locator('.annotation.is-editing textarea');
const hinglishSwitch = (page) => page.getByRole('button', { name: 'Type Hindi in English letters' });

async function editHindiLine(page) {
  await page.goto('/');
  await openPdf(page, await files.hindiScan());
  await waitForThumbnails(page, 1);
  await waitForPageCanvas(page);
  await startEditingText(page);
  const line = page.getByRole('button', { name: 'Edit text in image: चालान संख्या 117', exact: true });
  await expect(line).toBeVisible({ timeout: 90_000 });
  await line.click();
  await expect(box(page)).toBeFocused();
  await page.keyboard.press('End');
}

test('typing Hindi words in English letters into Hindi text writes them in Hindi', async ({ page, baseURL }) => {
  const errors = trackErrors(page);
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await editHindiLine(page);
  // On by itself, since the text is Hindi.
  await expect(hinglishSwitch(page)).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.type(' namaste');
  await expect(option(page, 'नमस्ते')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.type(' dhanyavad.');
  await expect(box(page)).toHaveValue('चालान संख्या 117 नमस्ते धन्यवाद.');
  await expect(suggestions(page)).toBeHidden();

  // Capitals stay as typed; Escape keeps one word in English.
  await page.keyboard.type(' EWS hello');
  await expect(option(page, 'hello (keep English)')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(suggestions(page)).toBeHidden();
  await expect(box(page)).toHaveValue('चालान संख्या 117 नमस्ते धन्यवाद. EWS hello');
  await page.keyboard.press('Escape'); // done editing

  const { bytes } = await downloadPdf(page);
  expect((await textLines(bytes)).map((line) => line.text)).toEqual(['चालान संख्या 117 नमस्ते धन्यवाद. EWS hello']);
  // The word list comes from the app itself.
  const origin = new URL(baseURL).origin;
  expect(requests.some((url) => url === `${origin}/hinglish/hi-words.tsv`)).toBe(true);
  expect(errors).toEqual([]);
});

test('another spelling can be picked with the arrow keys or a click', async ({ page }) => {
  await editHindiLine(page);
  await page.keyboard.type(' kam');
  const first = await suggestions(page).getByRole('option').first().textContent();
  const second = await suggestions(page).getByRole('option').nth(1).textContent();
  await page.keyboard.press('ArrowDown');
  await expect(suggestions(page).getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveValue(`चालान संख्या 117 ${second}`);
  expect(second).not.toBe(first);

  await page.keyboard.type(' ghar');
  await option(page, 'घर').click();
  await expect(box(page)).toHaveValue(`चालान संख्या 117 ${second} घर`);
  await expect(box(page)).toBeFocused();
});

test('Ctrl+Z brings back the English letters', async ({ page }) => {
  await editHindiLine(page);
  await page.keyboard.type(' namaste');
  await expect(option(page, 'नमस्ते')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(box(page)).toHaveValue('चालान संख्या 117 नमस्ते ');
  // The space may be undone first.
  await page.keyboard.press('ControlOrMeta+Z');
  if ((await box(page).inputValue()).endsWith('नमस्ते')) await page.keyboard.press('ControlOrMeta+Z');
  await expect(box(page)).toHaveValue(/^चालान संख्या 117 namaste ?$/);
});

test('words typed while the word list loads are converted when it has', async ({ page }) => {
  await editHindiLine(page);
  await page.keyboard.type(' namaste dhanyavad ');
  await expect(box(page)).toHaveValue('चालान संख्या 117 नमस्ते धन्यवाद ');
});

test('a word still being typed becomes Hindi when editing ends', async ({ page }) => {
  await editHindiLine(page);
  await page.keyboard.type(' shiksha');
  await expect(option(page, 'शिक्षा')).toBeVisible();
  await page.locator('#page-stage').click({ position: { x: 5, y: 5 } });
  await expect(page.getByRole('group', { name: 'Edited text: चालान संख्या 117 शिक्षा' })).toBeVisible();
});

test('off for English text until turned on, and the choice is remembered', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);
  await page.getByRole('button', { name: 'Add text' }).click();
  await expect(hinglishSwitch(page)).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.type('namaste ');
  await expect(box(page)).toHaveValue('namaste ');
  await expect(suggestions(page)).toBeHidden();

  // Turning it on doesn't stop the typing.
  await hinglishSwitch(page).click();
  await expect(hinglishSwitch(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('mera naam ');
  await expect(box(page)).toHaveValue('namaste मेरा नाम ');

  await page.reload();
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);
  await page.getByRole('button', { name: 'Add text' }).click();
  await expect(hinglishSwitch(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('aap kaise ho');
  await page.keyboard.press('ControlOrMeta+Enter'); // done: the last word too
  await expect(page.getByRole('group', { name: 'Text box: आप कैसे हो' })).toBeVisible();
});
