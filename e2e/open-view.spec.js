import { expect, test } from '@playwright/test';
import { files, openPdf, pageLabel, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

test('shows the empty state before a file is opened', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Edit a PDF in your browser' })).toBeVisible();
  await expect(page.locator('#viewer-bar')).toBeHidden();
});

test('opens a PDF and shows thumbnails and the first page', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openPdf(page, await files.letter());

  await waitForThumbnails(page, 4);
  await waitForPageCanvas(page);
  await expect(pageLabel(page)).toHaveText('Page 1 of 4');
  await expect(page.locator('.thumb-item').first()).toHaveClass(/is-current/);
  await expect(page).toHaveTitle('letter.pdf – PDF Editor');
  await page.screenshot({ path: 'test-results/screens/open-view.png' });
  expect(errors).toEqual([]);
});

test('navigates with thumbnails, buttons and Page Up/Down', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);

  await page.locator('.thumb-item').nth(2).click();
  await expect(pageLabel(page)).toHaveText('Page 3 of 4');

  await page.keyboard.press('PageDown');
  await expect(pageLabel(page)).toHaveText('Page 4 of 4');
  await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled();

  await page.getByRole('button', { name: 'Previous page' }).click();
  await expect(pageLabel(page)).toHaveText('Page 3 of 4');

  // Arrow keys move between thumbnails while one has focus.
  await page.locator('.thumb-item').nth(2).focus();
  await page.keyboard.press('ArrowUp');
  await expect(pageLabel(page)).toHaveText('Page 2 of 4');
  await expect(page.locator('.thumb-item').nth(1)).toBeFocused();
});

test('zooms in, out and back to fit width', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForPageCanvas(page);

  const fit = page.getByRole('button', { name: 'Fit width' });
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  const fitWidth = await page.locator('#page-stage').evaluate((el) => el.offsetWidth);
  // The page fills the viewer's width, less its 24 px padding on each side.
  const available = await page.locator('#viewer-scroll').evaluate((el) => el.clientWidth - 48);
  expect(Math.abs(fitWidth - available)).toBeLessThanOrEqual(1);

  // Zooming steps through fixed levels: out goes to the next one below.
  const label = page.locator('#zoom-label');
  const percent = async () => parseInt(await label.textContent(), 10);
  const fitPercent = await percent();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect(fit).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(percent).toBeLessThan(fitPercent);

  // 100% is the physical size: 8.5 in × 96 px/in.
  const zoomIn = page.getByRole('button', { name: 'Zoom in' });
  while ((await percent()) < 100) await zoomIn.click();
  await expect(label).toHaveText('100%');
  await expect.poll(() => page.locator('#page-stage').evaluate((el) => el.offsetWidth)).toBe(816);
  await waitForPageCanvas(page);

  await zoomIn.click();
  await expect(label).toHaveText('110%');

  await fit.click();
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.locator('#page-stage').evaluate((el) => el.offsetWidth)).toBe(fitWidth);
});

test('respects rotation and crop boxes already in the file', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.mixed());
  await waitForThumbnails(page, 3);

  const ratio = (i) =>
    page.locator('.thumb-image').nth(i).evaluate((img) => img.naturalWidth / img.naturalHeight);
  // Page 1 is A4 portrait with /Rotate 90, so it shows as landscape.
  expect(await ratio(0)).toBeCloseTo(841.89 / 595.28, 1);
  // Page 2 is cropped to 504 × 576 pt.
  expect(await ratio(1)).toBeCloseTo(504 / 576, 1);
  await page.screenshot({ path: 'test-results/screens/mixed.png' });
});

test('explains files it cannot open', async ({ page }) => {
  await page.goto('/');

  await openPdf(page, await files.notPdf());
  await expect(page.locator('.toast-error')).toContainText('“notes.pdf” isn\'t a PDF file.');

  await openPdf(page, await files.encrypted());
  await expect(page.locator('.toast-error').last()).toContainText('“locked.pdf” is password-protected or encrypted');

  await expect(page.locator('#empty-state')).toBeVisible();
});

test('opens a PDF dropped onto the page', async ({ page }) => {
  await page.goto('/');
  const file = await files.letter();
  const dataTransfer = await page.evaluateHandle(
    ({ bytes, name }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
      return dt;
    },
    { bytes: [...file.buffer], name: file.name },
  );
  await page.dispatchEvent('body', 'dragenter', { dataTransfer });
  await expect(page.locator('#drop-overlay')).toBeVisible();
  await page.dispatchEvent('body', 'drop', { dataTransfer });
  await expect(page.locator('#drop-overlay')).toBeHidden();
  await waitForThumbnails(page, 4);
});
