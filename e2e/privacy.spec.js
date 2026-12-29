import { expect, test } from '@playwright/test';
import {
  addPdf,
  downloadPdf,
  existingText,
  files,
  openPdf,
  startEditingText,
  trackErrors,
  waitForPageCanvas,
  waitForThumbnails,
} from './helpers.js';

test('a full editing session only talks to the app\'s own origin', async ({ page, baseURL }) => {
  const errors = trackErrors(page);
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  // Content Security Policy violations (production build only).
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });

  await page.goto('/');
  await openPdf(page, await files.mixed());
  await waitForThumbnails(page, 3);
  await addPdf(page, await files.letter());
  await waitForThumbnails(page, 7);
  await page.locator('.thumb-item').first().click();
  await waitForPageCanvas(page);
  await page.getByRole('button', { name: 'Rotate page left' }).click();
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.keyboard.type('Private note');
  await page.locator('#input-font-family').selectOption('serif');
  await page.getByRole('button', { name: 'Italic' }).click();
  await page.locator('.annotation-text textarea').focus();
  await page.keyboard.press('Escape');
  // Change text that was already in the file.
  await startEditingText(page);
  await existingText(page, 'Mixed 1 (Rotate 90) body text').click();
  await page.keyboard.type(' (edited)');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Edit text', exact: true }).click();
  await page.locator('#input-signature').setInputFiles(await files.signature());
  await expect(page.locator('.annotation-image img')).toHaveAttribute('src', /^blob:/);
  const { bytes } = await downloadPdf(page);
  expect(bytes.length).toBeGreaterThan(1000);

  const origin = new URL(baseURL).origin;
  const external = requests.filter((url) => !url.startsWith(origin) && !/^(blob|data):/.test(url));
  expect(external).toEqual([]);
  expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
  expect(errors).toEqual([]);
});

test('reading text in images (OCR) runs on this device too', async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const errors = trackErrors(page);
  const requests = [];
  // Requests from workers (the OCR engine runs in one) count too.
  page.context().on('request', (request) => requests.push(request.url()));
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });

  await page.goto('/');
  await openPdf(page, await files.scan());
  await waitForThumbnails(page, 1);
  await startEditingText(page);
  await page.getByRole('button', { name: 'Find text in images' }).click();
  const line = page.getByRole('button', { name: 'Edit text in image: Total due: 1,250.00' });
  await expect(line).toBeVisible({ timeout: 60_000 });
  await line.click();
  await page.keyboard.type(' paid');
  await page.keyboard.press('Escape');
  await downloadPdf(page);

  const origin = new URL(baseURL).origin;
  expect(requests.some((url) => url.includes('/tesseract/lang/eng.traineddata'))).toBe(true);
  expect(requests.filter((url) => !url.startsWith(origin) && !/^(blob|data):/.test(url))).toEqual([]);
  expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
  expect(errors).toEqual([]);
});
