import { expect, test } from '@playwright/test';
import { makeHostilePdf, makeHugeBlankPng } from '../test/fixtures.js';
import { activeContent } from '../test/pdf-inspect.js';
import { downloadPdf, files, openPdf, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

// What protects people using the editor, and their files, from hostile
// documents and pages. privacy.spec.js checks that nothing is sent away.

const preview = process.env.E2E_TARGET === 'preview';

test.describe('in the production build', () => {
  test.skip(!preview, 'The dev server cannot enforce the Content Security Policy.');

  test('the page and its workers are served with security headers', async ({ request }) => {
    for (const path of ['/', '/tesseract/worker.min.js']) {
      const response = await request.get(path);
      expect(response.ok()).toBe(true);
      const headers = response.headers();
      const policy = headers['content-security-policy'];
      expect(policy).toContain("default-src 'self'");
      expect(policy).toContain("connect-src 'self'");
      // No other site can show the editor in a frame (clickjacking).
      expect(policy).toContain("frame-ancestors 'none'");
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('no-referrer');
      expect(headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(headers['permissions-policy']).toContain('camera=()');
    }
  });

  test('HTML strings, foreign scripts and new policies are refused (Trusted Types)', async ({ page }) => {
    await page.goto('/');
    const results = await page.evaluate(() => {
      const attempt = (action) => {
        try {
          action();
          return 'allowed';
        } catch (error) {
          return error.name;
        }
      };
      return {
        innerHTML: attempt(() => { document.createElement('div').innerHTML = '<img src=x onerror=alert(1)>'; }),
        insertAdjacentHTML: attempt(() => document.body.insertAdjacentHTML('beforeend', '<b>injected</b>')),
        foreignWorker: attempt(() => new Worker('https://example.com/evil.js')),
        newPolicy: attempt(() => window.trustedTypes.createPolicy('mine', { createHTML: (html) => html })),
      };
    });
    expect(results).toEqual({ innerHTML: 'TypeError', insertAdjacentHTML: 'TypeError', foreignWorker: 'TypeError', newPolicy: 'TypeError' });
    await expect(page.getByText('injected')).toHaveCount(0);
  });

  test('PDF.js still reads files in its own worker', async ({ page }) => {
    const workers = [];
    page.on('worker', (worker) => workers.push(worker.url()));
    await page.goto('/');
    await openPdf(page, await files.letter());
    await waitForPageCanvas(page);
    expect(workers.some((url) => /pdf\.worker/.test(url))).toBe(true);
    expect(workers.every((url) => new URL(url).origin === new URL(page.url()).origin)).toBe(true);
  });
});

test('a PDF with scripts opens without running them, and is saved without them', async ({ page }) => {
  const errors = trackErrors(page);
  const dialogs = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  const popups = [];
  page.on('popup', (popup) => popups.push(popup.url()));
  await page.goto('/');
  const start = page.url();
  await openPdf(page, { name: 'hostile.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeHostilePdf()) });
  await waitForThumbnails(page, 2);
  await waitForPageCanvas(page);
  // Click where its links are: they are part of the picture, not active.
  const stage = page.locator('#page-stage');
  const box = await stage.boundingBox();
  for (const y of [81, 109, 139, 169, 229]) {
    await page.mouse.click(box.x + (96 / 612) * box.width, box.y + ((792 - y) / 792) * box.height);
  }
  await page.getByRole('button', { name: 'Next page' }).click();
  await waitForPageCanvas(page);

  const { bytes } = await downloadPdf(page);
  const saved = await activeContent(bytes);
  expect(saved.actionTypes).toEqual(['GoTo', 'URI', 'URI']);
  expect(saved.uris).toEqual(['https://example.com/next', 'https://example.com/report']);
  expect(saved).toMatchObject({ triggers: false, openAction: false, namedScripts: false });
  expect(dialogs).toEqual([]);
  expect(popups).toEqual([]);
  expect(page.url()).toBe(start);
  expect(errors).toEqual([]);
});

test('a picture far too large for a signature is refused before it is decoded', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForPageCanvas(page);
  // 100 megapixels (400 MB decoded) in a file of about 25 KB.
  const bomb = makeHugeBlankPng(10_000, 10_000);
  expect(bomb.length).toBeLessThan(100_000);
  await page.locator('#input-signature').setInputFiles({ name: 'bomb.png', mimeType: 'image/png', buffer: bomb });
  await expect(page.locator('.toast-error')).toContainText('“bomb.png” is too large a picture for a signature');
  await expect(page.locator('.annotation-image')).toHaveCount(0);
});
