import { expect, test } from '@playwright/test';
import { downloadPdf, files, openPdf, startEditingText, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

// The interface's animations: they play where they should, end, and leave
// nothing running once the page is ready. With reduced motion, nothing moves.

/** Animations that loop forever and are playing: none should be, at rest. */
const looping = (page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations === Infinity)
      .map((a) => `${a.animationName} (${a.effect.target?.className ?? ''}${a.effect.pseudoElement ?? ''})`),
  );

test('a document arrives with its parts sliding in, and then everything rests', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);
  await waitForPageCanvas(page);
  await expect(page.locator('#page-stage canvas')).toHaveClass(/is-entering/);
  // Thumbnails slide in once: afterwards, moving them doesn't replay it.
  await expect(page.locator('.thumb-item.is-new')).toHaveCount(0);
  // Drawn pages faded in over their loading shimmer, which has stopped.
  await expect(page.locator('.thumb-image.is-loaded').first()).toBeVisible();
  await expect(page.locator('.thumb-image[src]:not(.is-loaded)')).toHaveCount(0);
  await expect(page.locator('.thumb-frame.is-loading')).toHaveCount(0);
  await expect.poll(() => looping(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('editable text lights up when Edit text is turned on, but not when zooming', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForPageCanvas(page);
  await startEditingText(page);
  const layer = page.locator('.existing-text-layer');
  await expect(layer).toHaveClass(/is-revealing/);
  // Lower lines light up later.
  const delays = await page.locator('.existing-text').evaluateAll((buttons) =>
    buttons.map((b) => ({ top: parseFloat(b.style.top), delay: parseFloat(b.style.getPropertyValue('--reveal-delay')) })));
  const sorted = [...delays].sort((a, b) => a.top - b.top);
  expect(sorted.at(-1).delay).toBeGreaterThan(sorted[0].delay);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(layer).toHaveAttribute('data-ready', 'true');
  await expect(layer).not.toHaveClass(/is-revealing/);
});

test('messages leave smoothly, and pointing at one keeps it', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForPageCanvas(page);
  // Turning on Edit text the first time shows a tip.
  await page.getByRole('button', { name: 'Edit text' }).click();
  const toast = page.locator('.toast').filter({ hasText: 'Click any text' });
  await expect(toast).toHaveClass(/has-timer/);
  await toast.hover();
  await page.waitForTimeout(4500); // longer than it would stay
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Dismiss' }).click();
  await expect(toast).toHaveClass(/is-leaving/);
  await expect(toast).toHaveCount(0);
});

test('after a download, the Download button shows a check for a moment', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForPageCanvas(page);
  const button = page.locator('#btn-download');
  await downloadPdf(page);
  await expect(button).toHaveClass(/is-done/);
  await expect(button).toHaveAccessibleName('Download');
  await expect(button).not.toHaveClass(/is-done/, { timeout: 4000 });
});

test('a scanned page shows a scanner light while it is prepared, then a check', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await openPdf(page, await files.scan());
  await waitForPageCanvas(page);
  await page.getByRole('button', { name: 'Edit text' }).click();
  await expect(page.locator('#page-stage .scan-overlay')).toHaveCount(1);
  await expect(page.locator('#ocr-status')).toContainText('Ready to edit', { timeout: 100_000 });
  await expect(page.locator('#ocr-status')).toHaveClass(/is-ready/);
  await expect(page.locator('#page-stage .scan-overlay')).toHaveCount(0);
  await expect(page.locator('.existing-text-layer')).toHaveClass(/is-revealing/);
  await expect.poll(() => looping(page)).toEqual([]);
});

test.describe('with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('nothing moves: every animation ends at once', async ({ page }) => {
    await page.goto('/');
    // The welcome card's lights and rings are left out entirely.
    await expect.poll(() => looping(page)).toEqual([]);
    await openPdf(page, await files.letter());
    await waitForThumbnails(page, 4);
    await waitForPageCanvas(page);
    await startEditingText(page);
    await expect.poll(() => looping(page)).toEqual([]);
    const durations = await page.evaluate(() => document.getAnimations().map((a) => a.effect.getTiming().duration));
    expect(durations.every((d) => d <= 1)).toBe(true);
  });
});
