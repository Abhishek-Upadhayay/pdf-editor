import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import {
  makeEncryptedPdf,
  makeLabelledPdf,
  makeMixedPdf,
  makeSignaturePng,
} from '../test/fixtures.js';
import { ARABIC_SCAN_LINES, HINDI_SCAN_LINES, makeScannedPdf } from '../test/image-fixtures.js';
import { makeContentPdf, makeFormPdf } from '../test/text-fixtures.js';

export const files = {
  letter: async () => ({ name: 'letter.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeLabelledPdf({ pages: 4, prefix: 'Page' })) }),
  appendix: async () => ({ name: 'appendix.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeLabelledPdf({ pages: 2, prefix: 'Appendix' })) }),
  mixed: async () => ({ name: 'mixed.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeMixedPdf()) }),
  encrypted: async () => ({ name: 'locked.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeEncryptedPdf()) }),
  notPdf: async () => ({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('just some text') }),
  signature: async () => ({ name: 'signature.png', mimeType: 'image/png', buffer: makeSignaturePng() }),
  letterhead: async () => ({ name: 'letterhead.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeFormPdf()) }),
  scan: async () => ({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeScannedPdf({ format: 'jpeg' })) }),
  hindiScan: async () => ({
    name: 'hindi-scan.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await makeScannedPdf({ format: 'jpeg', lines: HINDI_SCAN_LINES, script: 'hindi' })),
  }),
  arabicScan: async () => ({
    name: 'arabic-scan.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await makeScannedPdf({ lines: ARABIC_SCAN_LINES, script: 'arabic' })),
  }),
  searchableScan: async () => ({ name: 'searchable-scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeScannedPdf({ textLayer: true })) }),
  code: async () => ({
    name: 'code.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await makeContentPdf({ fonts: { F1: 'Courier' }, content: 'BT /F1 12 Tf 72 700 Td (int main(void) { return 0; }) Tj 0 -14 Td (// unchanged) Tj ET' })),
  }),
  // Like the OCR layer of a scanned page: text drawn invisibly (render mode 3).
  scanned: async () => ({
    name: 'scanned.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await makeContentPdf({ content: 'BT /F1 14 Tf 3 Tr 72 700 Td (Invisible OCR text) Tj ET 0 Tr BT /F1 14 Tf 72 650 Td (Visible text) Tj ET' })),
  }),
};

/** Turns on Edit text and waits for the page's text to be clickable. */
export async function startEditingText(page) {
  await page.getByRole('button', { name: 'Edit text' }).click();
  await expect(page.locator('.existing-text-layer')).toHaveAttribute('data-ready', 'true');
}

/** The outline of a piece of existing text, by its words. */
export const existingText = (page, text) => page.getByRole('button', { name: `Edit text: ${text}`, exact: true });

/** Collects console errors and uncaught exceptions; the test fails on any. */
export function trackErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  return errors;
}

export async function openPdf(page, ...payloads) {
  await page.locator('#input-open').setInputFiles(payloads);
}

/** Uses "Add PDF" to append pages from more files. */
export async function addPdf(page, ...payloads) {
  await page.locator('#input-add').setInputFiles(payloads);
}

/** Dispatches a file drop on the page, as if dragged in from the desktop. */
export async function dropFiles(page, ...payloads) {
  const dataTransfer = await page.evaluateHandle((list) => {
    const dt = new DataTransfer();
    for (const { bytes, name, mimeType } of list) {
      dt.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
    }
    return dt;
  }, payloads.map((p) => ({ bytes: [...p.buffer], name: p.name, mimeType: p.mimeType })));
  await page.dispatchEvent('body', 'dragenter', { dataTransfer });
  const message = await page.locator('#drop-overlay-message').textContent();
  await page.dispatchEvent('body', 'drop', { dataTransfer });
  return message;
}

/**
 * Waits for `count` thumbnails, with every one inside the sidebar's visible
 * area rendered. Thumbnails further away render lazily, when scrolled to.
 */
export async function waitForThumbnails(page, count) {
  await expect(page.locator('.thumb-item')).toHaveCount(count);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const view = document.getElementById('sidebar').getBoundingClientRect();
        return [...document.querySelectorAll('.thumb-item')].every((li) => {
          const box = li.getBoundingClientRect();
          const inView = box.bottom > view.top && box.top < view.bottom;
          return !inView || li.querySelector('.thumb-image').hasAttribute('src');
        });
      }),
    )
    .toBe(true);
}

/** Waits until the current page has finished rendering and shows content. */
export async function waitForPageCanvas(page) {
  await expect(page.locator('#page-stage')).toHaveAttribute('aria-busy', 'false');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const canvas = document.querySelector('#page-stage canvas');
        if (!canvas || canvas.width === 0) return false;
        const ctx = canvas.getContext('2d');
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < data.length; i += 4 * 97) {
          if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) return true;
        }
        return false;
      }),
    )
    .toBe(true);
}

export const pageLabel = (page) => page.locator('#page-label');

/** Clicks Download and returns the saved file's name and bytes. */
export async function downloadPdf(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download' }).click(),
  ]);
  const bytes = new Uint8Array(await readFile(await download.path()));
  return { name: download.suggestedFilename(), bytes };
}

/** Labels of the pages in the downloaded file, e.g. ["Page 2", "Page 1"]. */
export function pageLabels(texts) {
  return texts.map((text) => text.match(/(Page|Appendix|Mixed) \d+/)?.[0] ?? '?');
}
