import { expect, test } from '@playwright/test';
import { pageDictionaryCount, textByPage } from '../test/pdf-inspect.js';
import {
  addPdf,
  downloadPdf,
  dropFiles,
  files,
  openPdf,
  pageLabel,
  pageLabels,
  trackErrors,
  waitForThumbnails,
} from './helpers.js';

test('Add PDF is only available once a document is open', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Add PDF' })).toBeDisabled();
});

test('appends pages from another PDF and downloads them together', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);

  await addPdf(page, await files.appendix());
  await waitForThumbnails(page, 6);
  await expect(page.locator('.toast').last()).toHaveText(/Added 2 pages at the end\./);
  // The first added page is shown.
  await expect(pageLabel(page)).toHaveText('Page 5 of 6');

  const { name, bytes } = await downloadPdf(page);
  expect(name).toBe('letter-edited.pdf');
  expect(pageLabels(await textByPage(bytes))).toEqual([
    'Page 1', 'Page 2', 'Page 3', 'Page 4', 'Appendix 1', 'Appendix 2',
  ]);
  expect(await pageDictionaryCount(bytes)).toBe(6);
  expect(errors).toEqual([]);
});

test('merged pages can be reordered, rotated and deleted like any other', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.appendix());
  await waitForThumbnails(page, 2);
  await addPdf(page, await files.letter());
  await waitForThumbnails(page, 6);

  // Current page is "Page 1" (third overall). Move it to the front.
  await page.getByRole('button', { name: 'Move page earlier' }).click();
  await page.getByRole('button', { name: 'Move page earlier' }).click();
  await page.getByRole('button', { name: 'Rotate page right' }).click();
  // Delete "Appendix 2", now third.
  await page.locator('.thumb-item').nth(2).click();
  await page.getByRole('button', { name: 'Delete page' }).click();

  const { name, bytes } = await downloadPdf(page);
  // Named after the file of the (new) first page.
  expect(name).toBe('letter-edited.pdf');
  expect(pageLabels(await textByPage(bytes))).toEqual(['Page 1', 'Appendix 1', 'Page 2', 'Page 3', 'Page 4']);
});

test('the same file can be added twice', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.appendix());
  await waitForThumbnails(page, 2);
  await addPdf(page, await files.appendix(), await files.appendix());
  await waitForThumbnails(page, 6);
  const { bytes } = await downloadPdf(page);
  expect(pageLabels(await textByPage(bytes))).toEqual([
    'Appendix 1', 'Appendix 2', 'Appendix 1', 'Appendix 2', 'Appendix 1', 'Appendix 2',
  ]);
});

test('thumbnails far down the list render once scrolled into view', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter(), await files.letter(), await files.letter());
  await waitForThumbnails(page, 12);

  const last = page.locator('.thumb-item').last();
  await expect(last.locator('.thumb-image')).not.toHaveAttribute('src');
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator('.thumb-image')).toHaveAttribute('src', /^blob:/);
});

test('dropping files onto an open document adds them instead of replacing it', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);

  const message = await dropFiles(page, await files.appendix());
  expect(message).toBe('Drop PDF files to add their pages at the end');
  await waitForThumbnails(page, 6);
});

test('a file that fails to load leaves the document as it was', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);

  await addPdf(page, await files.encrypted(), await files.appendix());
  await expect(page.locator('.toast-error')).toContainText('“locked.pdf” is password-protected');
  // The good file in the same batch is still added.
  await waitForThumbnails(page, 6);
});

test('merging counts as an unsaved edit', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);
  await addPdf(page, await files.appendix());
  await waitForThumbnails(page, 6);

  let asked = false;
  page.once('dialog', (dialog) => {
    asked = true;
    dialog.dismiss();
  });
  await openPdf(page, await files.mixed());
  await expect.poll(() => asked).toBe(true);
  await expect(page.locator('.thumb-item')).toHaveCount(6);
});
