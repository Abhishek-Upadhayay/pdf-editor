import { expect, test } from '@playwright/test';
import { imageObjectCount, imagePlacements } from '../test/pdf-inspect.js';
import { encodePng } from '../test/fixtures.js';
import { downloadPdf, files, openPdf, trackErrors, waitForPageCanvas, waitForThumbnails } from './helpers.js';

const images = (page) => page.locator('.annotation-image');

async function open(page, file = files.letter, pageCount = 4) {
  await page.goto('/');
  await openPdf(page, await file());
  await waitForThumbnails(page, pageCount);
  await waitForPageCanvas(page);
}

async function addSignature(page, payload) {
  await page.locator('#input-signature').setInputFiles(payload ?? (await files.signature()));
}

const stageScale = (page) => page.locator('#page-stage').evaluate((el) => el.offsetWidth / 612);

test('places a signature image and downloads it', async ({ page }) => {
  const errors = trackErrors(page);
  await open(page);
  await addSignature(page);

  const image = images(page);
  await expect(image).toHaveCount(1);
  await expect(image).toBeFocused();
  await expect(image.locator('img')).toHaveAttribute('src', /^blob:/);
  // 400×150 px signature, placed 180 pt wide.
  const box = await image.boundingBox();
  const scale = await stageScale(page);
  expect(box.width).toBeCloseTo(180 * scale, 0);
  expect(box.height).toBeCloseTo(67.5 * scale, 0);
  await expect(page.locator('.thumb-item').first().locator('.static-image')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/screens/signature.png' });

  const { bytes } = await downloadPdf(page);
  const [placements] = await imagePlacements(bytes);
  expect(placements).toHaveLength(1);
  const { topLeft, bottomRight } = placements[0];
  expect(bottomRight[0] - topLeft[0]).toBeCloseTo(180, 0);
  expect(topLeft[1] - bottomRight[1]).toBeCloseTo(67.5, 0);
  expect(errors).toEqual([]);
});

test('resizes with the handle, keeping the aspect ratio', async ({ page }) => {
  await open(page);
  await addSignature(page);
  const image = images(page);
  const before = await image.boundingBox();

  const handle = image.locator('.resize-handle');
  const h = await handle.boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 90, h.y + h.height / 2 + 5, { steps: 5 });
  await page.mouse.up();

  const after = await image.boundingBox();
  expect(after.x).toBeCloseTo(before.x, 0); // the top-left corner stays put
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(after.width - before.width).toBeCloseTo(90, 0);
  expect(after.width / after.height).toBeCloseTo(before.width / before.height, 1);

  // Keyboard: "-" shrinks by 10%.
  await image.focus();
  await page.keyboard.press('-');
  await expect.poll(async () => (await image.boundingBox()).width).toBeCloseTo(after.width / 1.1, 0);

  const { bytes } = await downloadPdf(page);
  const [[placement]] = await imagePlacements(bytes);
  const scale = await stageScale(page);
  expect(placement.bottomRight[0] - placement.topLeft[0]).toBeCloseTo(after.width / 1.1 / scale, 0);
});

test('cannot be resized beyond the page', async ({ page }) => {
  await open(page);
  await addSignature(page);
  const handle = images(page).locator('.resize-handle');
  const h = await handle.boundingBox();
  await page.mouse.move(h.x + 5, h.y + 5);
  await page.mouse.down();
  await page.mouse.move(h.x + 3000, h.y + 3000, { steps: 5 });
  await page.mouse.up();
  const box = await images(page).boundingBox();
  const stage = await page.locator('#page-stage').boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
});

test('signatures can be placed on several pages independently', async ({ page }) => {
  await open(page);
  await addSignature(page);
  await page.locator('.thumb-item').nth(2).click();
  await waitForPageCanvas(page);
  await addSignature(page);
  // Moving the second copy doesn't move the first.
  await images(page).focus();
  await page.keyboard.press('Shift+ArrowDown');

  const { bytes } = await downloadPdf(page);
  const placements = await imagePlacements(bytes);
  expect(placements.map((p) => p.length)).toEqual([1, 0, 1, 0]);
  // Each file was chosen separately, so each is embedded (image + alpha mask).
  expect(await imageObjectCount(bytes)).toBe(4);
});

test('is placed upright on a rotated page and turns with later rotations', async ({ page }) => {
  await open(page, files.mixed, 3); // page 1 has /Rotate 90
  await addSignature(page);
  const box = await images(page).boundingBox();
  expect(box.width).toBeGreaterThan(box.height); // upright, like the signature file

  await page.getByRole('button', { name: 'Rotate page right' }).click();
  await waitForPageCanvas(page);
  const turned = await images(page).boundingBox();
  expect(turned.height).toBeGreaterThan(turned.width);
});

test('JPEG photos are converted and kept upright', async ({ page }) => {
  await open(page);
  // Make a JPEG in the browser (no EXIF; checks the conversion path).
  const jpeg = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 300;
    canvas.height = 100;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 300, 100);
    ctx.fillStyle = '#123';
    ctx.fillRect(20, 40, 260, 20);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  await addSignature(page, { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg) });
  await expect(images(page)).toHaveCount(1);
  const box = await images(page).boundingBox();
  expect(box.width / box.height).toBeCloseTo(3, 1);
  const { bytes } = await downloadPdf(page);
  expect((await imagePlacements(bytes))[0]).toHaveLength(1);
});

test('rejects files that are not images', async ({ page }) => {
  await open(page);
  await addSignature(page, { name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('not really a png') });
  await expect(page.locator('.toast-error')).toContainText('“notes.png” isn\'t an image this browser can read.');
  await expect(images(page)).toHaveCount(0);
});

test('large images are scaled down before embedding', async ({ page }) => {
  await open(page);
  const big = encodePng(3000, 1000, new Uint8Array(3000 * 1000 * 4).fill(120));
  await addSignature(page, { name: 'big.png', mimeType: 'image/png', buffer: big });
  await expect(images(page)).toHaveCount(1);
  const natural = await images(page).locator('img').evaluate((img) => [img.naturalWidth, img.naturalHeight]);
  expect(natural).toEqual([2000, 667]);
});
