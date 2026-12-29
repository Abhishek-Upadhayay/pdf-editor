import { expect, test } from '@playwright/test';
import { fileContainsText, linkTargets, pageDictionaryCount, textByPage } from '../test/pdf-inspect.js';
import { downloadPdf, files, openPdf, pageLabel, pageLabels, trackErrors, waitForThumbnails } from './helpers.js';

test('deletes the current page and selects the next one', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);

  await page.locator('.thumb-item').nth(1).click();
  await page.getByRole('button', { name: 'Delete page' }).click();
  await expect(page.locator('.thumb-item')).toHaveCount(3);
  await expect(page.locator('.toast').last()).toHaveText(/Deleted page 2\./);
  // The old page 3 took its place.
  await expect(pageLabel(page)).toHaveText('Page 2 of 3');
  await expect(page.locator('.thumb-item').nth(1)).toHaveClass(/is-current/);

  const { bytes } = await downloadPdf(page);
  expect(pageLabels(await textByPage(bytes))).toEqual(['Page 1', 'Page 3', 'Page 4']);
  expect(errors).toEqual([]);
});

test('a deleted page is gone from the file, even when a link pointed to it', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter()); // page 1 links to page 4
  await waitForThumbnails(page, 4);

  await page.locator('.thumb-item').nth(3).click();
  await page.getByRole('button', { name: 'Delete page' }).click();
  // Deleting the last page selects the new last page.
  await expect(pageLabel(page)).toHaveText('Page 3 of 3');

  const { bytes } = await downloadPdf(page);
  expect(await pageDictionaryCount(bytes)).toBe(3);
  expect(await fileContainsText(bytes, 'Page 4')).toBe(false);
  expect((await linkTargets(bytes))[0]).toEqual([null]);
});

test('the last remaining page cannot be deleted', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.appendix());
  await waitForThumbnails(page, 2);

  const remove = page.getByRole('button', { name: 'Delete page' });
  await remove.click();
  await expect(page.locator('.thumb-item')).toHaveCount(1);
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAttribute('title', 'A PDF needs at least one page');
});
