import { expect, test } from '@playwright/test';
import { pageDictionaryCount, textByPage } from '../test/pdf-inspect.js';
import { downloadPdf, files, openPdf, trackErrors, waitForThumbnails } from './helpers.js';

test('Download is disabled until a document is open', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Download' })).toBeDisabled();
});

test('downloads the open document unchanged', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);

  const { name, bytes } = await downloadPdf(page);
  expect(name).toBe('letter-edited.pdf');
  const text = await textByPage(bytes);
  expect(text).toHaveLength(4);
  text.forEach((t, i) => expect(t).toContain(`Page ${i + 1} body text`));
  expect(await pageDictionaryCount(bytes)).toBe(4);
  expect(errors).toEqual([]);
});
