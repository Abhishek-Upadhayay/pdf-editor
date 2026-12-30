import { expect, test } from '@playwright/test';
import { textItems, textLines } from '../test/pdf-inspect.js';
import { downloadPdf, files, openPdf, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

const textBoxes = (page) => page.locator('.annotation-text');

async function open(page, file = files.letter, pageCount = 4) {
  await page.goto('/');
  await openPdf(page, await file());
  await waitForThumbnails(page, pageCount);
  await waitForPageCanvas(page);
}

/** Text items added by the editor (not part of the sample pages). */
async function addedText(bytes, pageIndex = 0) {
  const items = (await textItems(bytes))[pageIndex];
  return items.filter((item) => !/Page \d|Mixed \d/.test(item.str));
}

test('adds, types, and downloads a text box', async ({ page }) => {
  const errors = trackErrors(page);
  await open(page);

  await page.getByRole('button', { name: 'Add text' }).click();
  const box = textBoxes(page);
  await expect(box).toHaveCount(1);
  await expect(box.locator('textarea')).toBeFocused();
  await page.keyboard.type('Approved by Ada');
  await page.keyboard.press('Enter');
  await page.keyboard.type('2024-05-01');
  await page.keyboard.press('Escape');
  await expect(box).toBeFocused(); // edit mode left, box still selected
  await expect(page.locator('#group-selection')).toBeVisible();

  // The thumbnail shows the text too.
  await expect(page.locator('.thumb-item').first().locator('.static-text')).toHaveText('Approved by Ada\n2024-05-01');

  const { bytes } = await downloadPdf(page);
  expect((await addedText(bytes)).map((i) => i.str)).toEqual(['Approved by Ada', '2024-05-01']);
  expect(errors).toEqual([]);
});

test('an empty text box disappears when you click away', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add text' }).click();
  await expect(textBoxes(page)).toHaveCount(1);
  await page.locator('#page-stage').click({ position: { x: 30, y: 30 } });
  await expect(textBoxes(page)).toHaveCount(0);
  await expect(page.locator('#group-selection')).toBeHidden();
});

test('changes size and color, then deletes with the keyboard', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.keyboard.type('Styled');

  const size = page.getByLabel('Size');
  await size.fill('30');
  await expect(textBoxes(page)).toHaveCSS('font-size', /^\d+(\.\d+)?px$/);
  const fontPx = await textBoxes(page).evaluate((el) => parseFloat(el.style.fontSize));
  const scale = await page.locator('#page-stage').evaluate((el) => el.offsetWidth / 612);
  expect(fontPx).toBeCloseTo(30 * scale, 1);

  await page.locator('#input-text-color').evaluate((input) => {
    input.value = '#cc0000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(textBoxes(page)).toHaveCSS('color', 'rgb(204, 0, 0)');

  // New text boxes use the last size and color.
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.keyboard.type('Second');
  await page.keyboard.press('Escape');
  await expect(textBoxes(page).nth(1)).toHaveCSS('color', 'rgb(204, 0, 0)');

  const { bytes } = await downloadPdf(page);
  const items = await addedText(bytes);
  expect(items.map((i) => i.str)).toEqual(['Styled', 'Second']);
  expect(items[0].transform[0]).toBeCloseTo(30);

  await textBoxes(page).nth(1).focus();
  await page.keyboard.press('Delete');
  await expect(textBoxes(page)).toHaveCount(1);
});

test('edits existing text after a double-click', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.keyboard.type('Draft');
  await page.keyboard.press('Escape');

  await textBoxes(page).dblclick();
  await expect(textBoxes(page).locator('textarea')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' 2');
  await page.locator('#page-stage').click({ position: { x: 30, y: 30 } });

  const { bytes } = await downloadPdf(page);
  expect((await addedText(bytes)).map((i) => i.str)).toEqual(['Draft 2']);
});

test('moves text by dragging and with the arrow keys, inside the page', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.keyboard.type('Move me');
  await page.keyboard.press('Escape');

  const box = textBoxes(page);
  const before = await box.boundingBox();
  await page.mouse.move(before.x + 10, before.y + 5);
  await page.mouse.down();
  await page.mouse.move(before.x + 110, before.y + 65, { steps: 5 });
  await page.mouse.up();
  const after = await box.boundingBox();
  expect(after.x - before.x).toBeCloseTo(100, 0);
  expect(after.y - before.y).toBeCloseTo(60, 0);

  // Arrow keys move 1 pt, Shift+arrow 10 pt.
  await box.focus();
  await page.keyboard.press('Shift+ArrowLeft');
  const scale = await page.locator('#page-stage').evaluate((el) => el.offsetWidth / 612);
  const nudged = await box.boundingBox();
  expect(after.x - nudged.x).toBeCloseTo(10 * scale, 0);

  // Dragging far outside stops at the page edge.
  const stage = await page.locator('#page-stage').boundingBox();
  await page.mouse.move(nudged.x + 5, nudged.y + 5);
  await page.mouse.down();
  await page.mouse.move(nudged.x - 2000, nudged.y - 2000, { steps: 5 });
  await page.mouse.up();
  const clamped = await box.boundingBox();
  expect(clamped.x).toBeCloseTo(stage.x, 0);
  expect(clamped.y).toBeCloseTo(stage.y, 0);

  // The exported text starts at the page's top-left corner too.
  const { bytes } = await downloadPdf(page);
  const [item] = await addedText(bytes);
  expect(item.transform[4]).toBeCloseTo(0, 0);
  expect(item.transform[5]).toBeGreaterThan(792 - 14 * 1.2);
});

test('warns about characters no available font has', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add text' }).click();
  // ✓ comes from a symbols font; there is no font for emoji.
  await page.keyboard.type('Checked ✓ 😀');
  await expect(page.locator('#text-warning')).toBeVisible();
  await page.keyboard.press('Escape');

  const { bytes } = await downloadPdf(page);
  const lines = (await textLines(bytes)).map((l) => l.text).filter((t) => !/Page \d/.test(t));
  expect(lines).toEqual(['Checked ✓ ?']);
  await expect(page.locator('.toast').last()).toContainText('1 character that no available font has was saved as “?”');
});

test('selection is cleared when switching pages', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.keyboard.type('Page one note');
  await page.keyboard.press('Escape');
  await expect(page.locator('#group-selection')).toBeVisible();

  await page.keyboard.press('PageDown');
  await expect(page.locator('#group-selection')).toBeHidden();
  await expect(textBoxes(page)).toHaveCount(0);
  await page.keyboard.press('PageUp');
  await expect(textBoxes(page)).toHaveCount(1);
});
