import { expect, test } from '@playwright/test';
import { rotations } from '../test/pdf-inspect.js';
import { downloadPdf, files, openPdf, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

const stageRatio = (page) =>
  page.locator('#page-stage').evaluate((el) => el.offsetWidth / el.offsetHeight);
const thumbRatio = (page, i) =>
  page.locator('.thumb-image').nth(i).evaluate((img) => img.naturalWidth / img.naturalHeight);

test('rotates pages on screen and in the downloaded file', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  // Page 1 of this file already has /Rotate 90 (A4 shown as landscape).
  await openPdf(page, await files.mixed());
  await waitForThumbnails(page, 3);
  await waitForPageCanvas(page);
  expect(await stageRatio(page)).toBeGreaterThan(1);

  await page.getByRole('button', { name: 'Rotate page right' }).click();
  // 90 + 90 = 180: portrait again, upside down.
  await expect.poll(() => stageRatio(page)).toBeLessThan(1);
  await waitForPageCanvas(page);
  await expect(page.locator('.thumb-image[src]')).toHaveCount(3);
  expect(await thumbRatio(page, 0)).toBeLessThan(1);
  await page.screenshot({ path: 'test-results/screens/rotate-180.png' });

  // Page 2: rotate left once (0 -> 270).
  await page.locator('.thumb-item').nth(1).click();
  await page.getByRole('button', { name: 'Rotate page left' }).click();
  await expect(page.locator('.thumb-image[src]')).toHaveCount(3);
  expect(await thumbRatio(page, 1)).toBeGreaterThan(1);

  const { bytes } = await downloadPdf(page);
  expect(await rotations(bytes)).toEqual([180, 270, 0]);
  expect(errors).toEqual([]);
});

test('four quarter turns bring a page back to where it started', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);
  const right = page.getByRole('button', { name: 'Rotate page right' });
  for (let i = 0; i < 4; i++) await right.click();
  const { bytes } = await downloadPdf(page);
  expect(await rotations(bytes)).toEqual([0, 0, 0, 0]);
});
