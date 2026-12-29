import { expect, test } from '@playwright/test';
import { decodedStreams, fileContainsText, textByPage, textItems } from '../test/pdf-inspect.js';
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

async function open(page, file = files.letter, pageCount = 4) {
  await page.goto('/');
  await openPdf(page, await file());
  await waitForThumbnails(page, pageCount);
  await waitForPageCanvas(page);
}

const editedBoxes = (page) => page.locator('.annotation.is-replacement');

/** Clicks a piece of existing text and replaces all of it with `text`. */
async function replaceText(page, original, text) {
  await existingText(page, original).click();
  const input = editedBoxes(page).last().locator('textarea');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(original);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
}

test('Edit text is off until you turn it on, and Escape turns it off', async ({ page }) => {
  await open(page);
  await expect(page.locator('.existing-text-layer')).toBeHidden();
  await startEditingText(page);
  await expect(page.getByRole('button', { name: 'Edit text', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(existingText(page, 'Page 1 body text')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.existing-text-layer')).toBeHidden();
});

test('changes text that was already in the PDF', async ({ page }) => {
  const errors = trackErrors(page);
  await open(page);
  await startEditingText(page);
  await replaceText(page, 'Page 1 body text', 'Page 1 corrected text');
  await expect(page.locator('#selection-label')).toHaveText('Edited text');

  // The original is gone from the rendered page, so it is no longer offered.
  await expect(existingText(page, 'Page 1 body text')).toHaveCount(0);
  await expect(existingText(page, 'Page 1')).toHaveCount(1);
  await page.locator('#page-stage').click({ position: { x: 5, y: 400 } }); // deselect
  await expect(editedBoxes(page)).toHaveCount(1);
  await page.screenshot({ path: 'test-results/screens/edit-existing.png' });

  const { bytes } = await downloadPdf(page);
  const [first, second] = await textByPage(bytes);
  expect(first).toContain('Page 1 corrected text');
  expect(first).not.toContain('body text');
  expect(second).toContain('Page 2 body text');
  // Gone from the file, not covered up.
  expect(await fileContainsText(bytes, 'Page 1 body text')).toBe(false);
  expect(errors).toEqual([]);
});

test('puts the new text exactly on the original baseline, in the original style', async ({ page }) => {
  await open(page);
  const before = (await textItems((await downloadPdf(page)).bytes))[0];
  await startEditingText(page);

  // The white bold header: Helvetica-Bold, white.
  await replaceText(page, 'Page 1', 'Chapter 1');
  await expect(page.locator('#input-font-family')).toHaveValue('sans');
  await expect(page.locator('#btn-bold')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#btn-italic')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#input-text-color')).toHaveValue('#ffffff');
  await expect(page.locator('#input-font-size')).toHaveValue('24');

  const { bytes } = await downloadPdf(page);
  const after = (await textItems(bytes))[0];
  const original = before.find((i) => i.str === 'Page 1');
  const edited = after.find((i) => i.str === 'Chapter 1');
  expect(edited.transform[4]).toBeCloseTo(original.transform[4], 1);
  expect(edited.transform[5]).toBeCloseTo(original.transform[5], 1);
  expect(edited.transform[0]).toBeCloseTo(original.transform[0], 3);
  const streams = await decodedStreams(bytes);
  expect(streams.some((s) => /\b1 1 1 rg\b/.test(s))).toBe(true);
});

test('opening text and leaving it unchanged changes nothing', async ({ page }) => {
  await open(page);
  await startEditingText(page);
  await existingText(page, 'Page 1 body text').click();
  await expect(editedBoxes(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.locator('#page-stage').click({ position: { x: 5, y: 400 } });
  await expect(editedBoxes(page)).toHaveCount(0);
  await expect(existingText(page, 'Page 1 body text')).toHaveCount(1);

  // Nothing to lose, so opening another file doesn't ask.
  let asked = false;
  page.on('dialog', (dialog) => {
    asked = true;
    dialog.dismiss();
  });
  await openPdf(page, await files.appendix());
  await waitForThumbnails(page, 2);
  expect(asked).toBe(false);
});

test('deletes existing text, and restores it', async ({ page }) => {
  await open(page);
  await startEditingText(page);
  await existingText(page, 'Page 1 body text').click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Delete');
  await expect(page.locator('.toast').last()).toContainText('Text deleted.');
  await expect(page.locator('.annotation.is-erased')).toHaveCount(1);

  let { bytes } = await downloadPdf(page);
  expect((await textByPage(bytes))[0]).not.toContain('body text');

  // The deleted text is still selected; bring it back.
  await page.getByRole('button', { name: 'Restore original' }).click();
  await expect(editedBoxes(page)).toHaveCount(0);
  await expect(existingText(page, 'Page 1 body text')).toHaveCount(1);
  ({ bytes } = await downloadPdf(page));
  expect((await textByPage(bytes))[0]).toContain('Page 1 body text');
});

test('deleted text can be found and restored later with Edit text on', async ({ page }) => {
  await open(page);
  await startEditingText(page);
  await existingText(page, 'Page 1 body text').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.locator('#page-stage').click({ position: { x: 5, y: 400 } });
  const erased = page.locator('.annotation.is-erased');
  await expect(erased).toBeVisible();
  await expect(erased.locator('textarea')).toHaveAttribute('placeholder', 'Page 1 body text');

  // Hidden while Edit text is off.
  await page.getByRole('button', { name: 'Edit text', exact: true }).click();
  await expect(erased).toBeHidden();
  await startEditingText(page);
  await erased.click();
  await page.getByRole('button', { name: 'Restore original' }).click();
  await expect(existingText(page, 'Page 1 body text')).toHaveCount(1);
});

test('edits text on rotated and cropped pages', async ({ page }) => {
  await open(page, files.mixed, 3);
  for (const [index, words] of [[0, 'Mixed 1 (Rotate 90) body text'], [1, 'Mixed 2 (cropped) body text']]) {
    await page.locator('.thumb-item').nth(index).click();
    await waitForPageCanvas(page);
    if (index === 0) await startEditingText(page);
    else await expect(page.locator('.existing-text-layer')).toHaveAttribute('data-ready', 'true');
    await replaceText(page, words, `Edited ${index + 1}`);
  }
  const { bytes } = await downloadPdf(page);
  const pages = await textItems(bytes);
  for (const [index, words] of [[0, 'Mixed 1 (Rotate 90) body text'], [1, 'Mixed 2 (cropped) body text']]) {
    const strings = pages[index].map((i) => i.str);
    expect(strings).toContain(`Edited ${index + 1}`);
    expect(strings).not.toContain(words);
  }
});

test('edits text inside a shared letterhead on one page only', async ({ page }) => {
  await open(page, files.letterhead, 2);
  await startEditingText(page);
  // Page 1 shows the letterhead twice; edit the top one.
  await page.getByRole('button', { name: 'Edit text: ACME Letterhead' }).first().click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('ACME Ltd');
  await page.keyboard.press('Escape');
  const { bytes } = await downloadPdf(page);
  const [one, two] = await textItems(bytes);
  expect(one.map((i) => i.str).sort()).toEqual(['ACME Letterhead', 'ACME Ltd', 'First page body']);
  expect(two.map((i) => i.str)).toEqual(['ACME Letterhead', 'Second page body']);
});

test('explains why invisible scanned text cannot be edited', async ({ page }) => {
  await open(page, files.scanned, 1);
  await startEditingText(page);
  await existingText(page, 'Invisible OCR text').click();
  await expect(page.locator('.toast').last()).toContainText('This text is invisible');
  await expect(editedBoxes(page)).toHaveCount(0);
  // Visible text on the same page still works.
  await replaceText(page, 'Visible text', 'Still editable');
  await expect(editedBoxes(page)).toHaveCount(1);
});

test('edits a whole line of monospaced text, in a monospaced font', async ({ page }) => {
  await open(page, files.code, 1);
  await startEditingText(page);
  await replaceText(page, 'int main(void) { return 0; }', 'int main(void) { return 1; }');
  await expect(page.locator('#input-font-family')).toHaveValue('mono');
  const { bytes } = await downloadPdf(page);
  // PDF.js returns monospaced words and spaces as separate items.
  const text = (await textByPage(bytes))[0].replace(/\s+/g, ' ');
  expect(text).toContain('return 1;');
  expect(text).not.toContain('return 0;');
  expect(text).toContain('// unchanged');
});

test('the thumbnail shows the edited text', async ({ page }) => {
  await open(page);
  await startEditingText(page);
  await replaceText(page, 'Page 1 body text', 'Thumbnail check');
  const thumb = page.locator('.thumb-item').first();
  await expect(thumb.locator('.static-text')).toHaveText('Thumbnail check');
});
