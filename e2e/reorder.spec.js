import { expect, test } from '@playwright/test';
import { textByPage } from '../test/pdf-inspect.js';
import {
  downloadPdf,
  files,
  openPdf,
  pageLabel,
  pageLabels,
  trackErrors,
  waitForThumbnails,
} from './helpers.js';

// Tall enough to show all four thumbnails. Playwright's dragTo() scrolls the
// sidebar after pressing the mouse, which would start the drag from a
// different thumbnail than intended.
test.use({ viewport: { width: 1280, height: 1200 } });

async function openLetter(page) {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);
}

const thumbs = (page) => page.locator('.thumb-item');

test('moves the current page with the toolbar buttons', async ({ page }) => {
  const errors = trackErrors(page);
  await openLetter(page);
  const earlier = page.getByRole('button', { name: 'Move page earlier' });
  const later = page.getByRole('button', { name: 'Move page later' });

  await expect(earlier).toBeDisabled(); // already first
  await later.click();
  await later.click();
  await expect(pageLabel(page)).toHaveText('Page 3 of 4');
  await expect(thumbs(page).nth(2)).toHaveClass(/is-current/);

  await page.locator('.thumb-item').nth(3).click();
  await expect(later).toBeDisabled(); // last
  await earlier.click();

  const { bytes } = await downloadPdf(page);
  // Page 1 moved to third place, then page 4 moved before it.
  expect(pageLabels(await textByPage(bytes))).toEqual(['Page 2', 'Page 3', 'Page 4', 'Page 1']);
  expect(errors).toEqual([]);
});

test('reorders pages by dragging thumbnails', async ({ page }) => {
  await openLetter(page);

  // Drag page 1 onto the lower half of page 3: it lands after page 3.
  const target = thumbs(page).nth(2);
  const box = await target.boundingBox();
  await thumbs(page).nth(0).dragTo(target, { targetPosition: { x: box.width / 2, y: box.height - 8 } });
  await expect(thumbs(page).nth(2)).toHaveClass(/is-current/);
  await expect(pageLabel(page)).toHaveText('Page 3 of 4');

  // Drag the last page onto the upper half of the first: it lands first.
  const first = thumbs(page).nth(0);
  await thumbs(page).nth(3).dragTo(first, { targetPosition: { x: 20, y: 8 } });

  const { bytes } = await downloadPdf(page);
  expect(pageLabels(await textByPage(bytes))).toEqual(['Page 4', 'Page 2', 'Page 3', 'Page 1']);
});

test('dropping a page back where it started changes nothing', async ({ page }) => {
  await openLetter(page);
  const second = thumbs(page).nth(1);
  await second.dragTo(second, { targetPosition: { x: 20, y: 8 } });
  await expect(thumbs(page).nth(0)).toHaveClass(/is-current/);
  // No edit happened, so opening another file doesn't ask to discard changes.
  let dialogs = 0;
  page.on('dialog', (dialog) => {
    dialogs += 1;
    dialog.dismiss();
  });
  await openPdf(page, await files.appendix());
  await waitForThumbnails(page, 2);
  expect(dialogs).toBe(0);
});

test('asks before discarding unsaved edits', async ({ page }) => {
  await openLetter(page);
  await page.getByRole('button', { name: 'Move page later' }).click();

  // Cancel: the edited document stays.
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('Changes you haven\'t downloaded will be lost');
    dialog.dismiss();
  });
  await openPdf(page, await files.appendix());
  await expect(thumbs(page)).toHaveCount(4);

  // Downloading saves the edits, so no question afterwards.
  await downloadPdf(page);
  await openPdf(page, await files.appendix());
  await waitForThumbnails(page, 2);
});
