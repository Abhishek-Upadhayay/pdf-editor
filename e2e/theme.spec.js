import { expect, test } from '@playwright/test';
import { files, openPdf, trackErrors, waitForPageCanvas } from './helpers.js';

// The light and dark themes: which one shows, and that only the interface
// changes with them.

const theme = (page) => page.locator('html').getAttribute('data-theme');
const background = (page, selector) => page.locator(selector).evaluate((el) => getComputedStyle(el).backgroundColor);

test.describe('on a system set to dark', () => {
  test.use({ colorScheme: 'dark' });

  test('the dark theme shows from the start, until the switch picks the other', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    expect(await theme(page)).toBe('dark');
    const toggle = page.getByRole('button', { name: 'Dark theme' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    expect(await theme(page)).toBe('light');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    // Remembered, over the system's.
    await page.reload();
    expect(await theme(page)).toBe('light');
    await expect(page.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'false');
    expect(errors).toEqual([]);
  });

  test('pages stay white paper, and text boxes keep their colors', async ({ page }) => {
    await page.goto('/');
    await openPdf(page, await files.letter());
    await waitForPageCanvas(page);
    expect(await background(page, '#page-stage')).toBe('rgb(255, 255, 255)');
    expect(await background(page, '.inspector')).not.toBe('rgb(255, 255, 255)');
    await page.getByRole('button', { name: 'Add text' }).click();
    await page.keyboard.type('Approved');
    const color = await page.locator('.annotation-text').evaluate((el) => getComputedStyle(el).color);
    expect(color).toBe('rgb(0, 0, 0)');
  });
});

test.describe('on a system set to light', () => {
  test.use({ colorScheme: 'light' });

  test('the light theme shows, and follows the system while nothing was chosen', async ({ page }) => {
    await page.goto('/');
    expect(await theme(page)).toBe('light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => theme(page)).toBe('dark');
    // Once chosen, the system no longer decides.
    await page.getByRole('button', { name: 'Dark theme' }).click();
    expect(await theme(page)).toBe('light');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(100);
    expect(await theme(page)).toBe('light');
  });
});
