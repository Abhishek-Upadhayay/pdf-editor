// Checks that annotations land in the downloaded PDF exactly where they were
// shown on screen. The red "ink" of the annotation is located twice: in a
// screenshot of the editor overlay (with the page canvas hidden), and in
// PDF.js's rendering of the downloaded file reopened in the editor.
import { expect, test } from '@playwright/test';
import { encodePng } from '../test/fixtures.js';
import { decodedStreams, textItems } from '../test/pdf-inspect.js';
import { downloadPdf, files, openPdf, waitForPageCanvas, waitForThumbnails } from './helpers.js';

// Tall enough for a whole fit-width page, so screenshots need no scrolling.
test.use({ viewport: { width: 1280, height: 1800 } });

const TOLERANCE = 2; // CSS px; covers anti-aliasing differences

/**
 * Bounding box of pure-red pixels, in the given pixel data's units. The
 * sample pages' header bands are a softer red (217, 77, 64) and don't count.
 */
function findRedInk(data, width, height) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] > 200 && data[i + 1] < 50 && data[i + 2] < 50) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return maxX < 0 ? null : { left: minX, top: minY, right: maxX + 1, bottom: maxY + 1 };
}

/** Red ink of the overlay alone, in stage CSS pixels. */
async function overlayInk(page) {
  await page.locator('#page-stage canvas').evaluate((c) => { c.style.visibility = 'hidden'; });
  const png = await page.locator('#page-stage').screenshot();
  await page.locator('#page-stage canvas').evaluate((c) => { c.style.visibility = ''; });
  return page.evaluate(
    async ({ b64, finder }) => {
      const find = new Function(`return (${finder})`)();
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const box = find(ctx.getImageData(0, 0, img.width, img.height).data, img.width, img.height);
      const ratio = img.width / document.getElementById('page-stage').offsetWidth;
      return box && Object.fromEntries(Object.entries(box).map(([k, v]) => [k, v / ratio]));
    },
    { b64: png.toString('base64'), finder: findRedInk.toString() },
  );
}

/** Red ink of the rendered page canvas, in stage CSS pixels. */
async function canvasInk(page) {
  await waitForPageCanvas(page);
  return page.locator('#page-stage canvas').evaluate((canvas, finder) => {
    const find = new Function(`return (${finder})`)();
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const box = find(data, canvas.width, canvas.height);
    const ratio = canvas.width / canvas.parentElement.offsetWidth;
    return box && Object.fromEntries(Object.entries(box).map(([k, v]) => [k, v / ratio]));
  }, findRedInk.toString());
}

async function addRedText(page, text, fontSize = 24) {
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.keyboard.type(text);
  await styleSelectedRed(page, fontSize);
}

/** Makes the selected text box red at `fontSize`, then deselects it. */
async function styleSelectedRed(page, fontSize) {
  await page.getByLabel('Size').fill(String(fontSize));
  await page.locator('#input-text-color').evaluate((input) => {
    input.value = '#ff0000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // Deselect, so no selection frame is drawn.
  await page.locator('#page-stage').click({ position: { x: 3, y: 3 } });
  await expect(page.locator('.annotation.is-selected')).toHaveCount(0);
}

async function reopenDownload(page, pageCount, pageIndex) {
  const { name, bytes } = await downloadPdf(page);
  await openPdf(page, { name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page).toHaveTitle(`${name} – PDF Editor`);
  await waitForThumbnails(page, pageCount);
  if (pageIndex > 0) await page.locator('.thumb-item').nth(pageIndex).click();
}

function expectSameBox(actual, expected) {
  expect(actual, 'annotation ink found in the PDF').not.toBeNull();
  for (const side of ['left', 'top', 'right', 'bottom']) {
    expect(Math.abs(actual[side] - expected[side]), `${side}: PDF ${actual[side]} vs screen ${expected[side]}`)
      .toBeLessThanOrEqual(TOLERANCE);
  }
}

const cases = [
  { title: 'an unrotated page', file: files.letter, pages: 4, index: 0 },
  { title: 'a page with /Rotate 90 in the file', file: files.mixed, pages: 3, index: 0 },
  { title: 'a cropped page', file: files.mixed, pages: 3, index: 1 },
  { title: 'a small page', file: files.mixed, pages: 3, index: 2 },
];

for (const { title, file, pages, index } of cases) {
  test(`text lands where it was shown on ${title}`, async ({ page }) => {
    await page.goto('/');
    await openPdf(page, await file());
    await waitForThumbnails(page, pages);
    if (index > 0) await page.locator('.thumb-item').nth(index).click();
    await waitForPageCanvas(page);

    await addRedText(page, 'Signed: Ada\nLovelace');
    const onScreen = await overlayInk(page);
    expect(onScreen).not.toBeNull();

    await reopenDownload(page, pages, index);
    expectSameBox(await canvasInk(page), onScreen);
  });
}

/** A solid red 240×90 px image with a transparent margin. */
function redStampPng() {
  const width = 240;
  const height = 90;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 10; y < height - 10; y++) {
    for (let x = 10; x < width - 10; x++) rgba.set([255, 0, 0, 255], (y * width + x) * 4);
  }
  return { name: 'stamp.png', mimeType: 'image/png', buffer: encodePng(width, height, rgba) };
}

for (const { title, file, pages, index } of cases) {
  test(`images land where they were shown on ${title}`, async ({ page }) => {
    await page.goto('/');
    await openPdf(page, await file());
    await waitForThumbnails(page, pages);
    if (index > 0) await page.locator('.thumb-item').nth(index).click();
    await waitForPageCanvas(page);

    await page.locator('#input-signature').setInputFiles(redStampPng());
    await expect(page.locator('.annotation-image img')).toHaveAttribute('src', /^blob:/);
    await page.locator('#page-stage').click({ position: { x: 3, y: 3 } });
    await expect(page.locator('.annotation.is-selected')).toHaveCount(0);
    const onScreen = await overlayInk(page);
    expect(onScreen).not.toBeNull();

    await reopenDownload(page, pages, index);
    expectSameBox(await canvasInk(page), onScreen);
  });
}

// PDF viewers draw the standard fonts with whatever outlines they have (in
// this test machine, PDF.js falls back to system fonts), so ink can't be
// compared for every font. What the export controls is geometry: where
// each line's baseline is and how far its characters advance. Those must
// match the screen exactly, in every font and style.
const styles = [
  { title: 'bold sans', family: 'sans', bold: true, italic: false, font: 'Helvetica-Bold' },
  { title: 'italic sans', family: 'sans', bold: false, italic: true, font: 'Helvetica-Oblique' },
  { title: 'serif', family: 'serif', bold: false, italic: false, font: 'Times-Roman' },
  { title: 'bold italic serif', family: 'serif', bold: true, italic: true, font: 'Times-BoldItalic' },
  { title: 'mono', family: 'mono', bold: false, italic: false, font: 'Courier' },
  { title: 'bold mono', family: 'mono', bold: true, italic: false, font: 'Courier-Bold' },
];

for (const { title, family, bold, italic, font } of styles) {
  test(`${title} text keeps its baseline and width`, async ({ page }) => {
    await page.goto('/');
    await openPdf(page, await files.letter());
    await waitForThumbnails(page, 4);
    await waitForPageCanvas(page);

    const line = 'Quill & Ink, 1984 WAVY';
    await page.getByRole('button', { name: 'Add text' }).click();
    await page.keyboard.type(line);
    await page.locator('#input-font-family').selectOption(family);
    if (bold) await page.getByRole('button', { name: 'Bold' }).click();
    if (italic) await page.getByRole('button', { name: 'Italic' }).click();
    await page.getByLabel('Size').fill('26');
    await page.keyboard.press('Tab');

    // Measure the text in the annotation's computed font at 1000 px, where
    // the browser's rounding to whole pixels doesn't matter, and scale it to
    // the annotation's size. That is the geometry the screen intends.
    const screen = await page.locator('.annotation-text').evaluate((el, text) => {
      const style = getComputedStyle(el);
      const mirror = document.createElement('div');
      for (const key of ['fontFamily', 'fontWeight', 'fontStyle', 'fontKerning', 'fontVariantLigatures', 'fontFeatureSettings']) {
        mirror.style[key] = style[key];
      }
      Object.assign(mirror.style, { position: 'absolute', left: '0', top: '0', whiteSpace: 'pre', fontSize: '1000px', lineHeight: '1.2' });
      const words = document.createTextNode(text);
      const marker = document.createElement('span');
      Object.assign(marker.style, { display: 'inline-block', width: '1px', height: '0', verticalAlign: 'baseline' });
      mirror.append(words, marker);
      document.body.append(mirror);
      const range = document.createRange();
      range.selectNodeContents(words);
      const em = parseFloat(style.fontSize) / 1000;
      const width = range.getBoundingClientRect().width * em;
      const baseline = (marker.getBoundingClientRect().top - mirror.getBoundingClientRect().top) * em;
      // The first family in the list must have a loaded face in this style.
      const unquote = (name) => name.trim().replace(/^["']|["']$/g, '');
      const weight = (w) => ({ normal: '400', bold: '700' })[w] ?? w;
      const first = unquote(style.fontFamily.split(',')[0]);
      const loaded = [...document.fonts].some(
        (face) => unquote(face.family) === first && face.status === 'loaded'
          && weight(face.weight) === weight(style.fontWeight) && face.style === style.fontStyle,
      );
      mirror.remove();
      return { left: parseFloat(el.style.left), top: parseFloat(el.style.top), width, baseline, loaded, family: style.fontFamily };
    }, line);
    expect(screen.loaded, `${screen.family} is loaded`).toBe(true);
    const scale = await page.locator('#page-stage').evaluate((el) => el.offsetWidth / 612);

    const { bytes } = await downloadPdf(page);
    // PDF.js reports monospaced words as separate items; put the line together.
    const [items] = await textItems(bytes);
    const parts = items.filter((i) => line.includes(i.str) && !/^Page/.test(i.str)).sort((a, b) => a.transform[4] - b.transform[4]);
    expect(parts.map((i) => i.str).join(' ')).toBe(line);
    const start = parts[0].transform[4];
    const end = parts.at(-1).transform[4] + parts.at(-1).width;
    const baselineY = parts[0].transform[5];
    // Letter page, not rotated: CSS x = x × scale, CSS y = (792 − y) × scale.
    expect(Math.abs(start * scale - screen.left)).toBeLessThan(0.5);
    expect(Math.abs((792 - baselineY) * scale - (screen.top + screen.baseline))).toBeLessThan(0.75);
    expect(Math.abs((end - start) * scale - screen.width)).toBeLessThan(0.5);
    // And it was written in the chosen standard font: pdf-lib names font
    // resources after the font, e.g. "/Times-Roman-8823711 26 Tf".
    const hex = Buffer.from(line, 'latin1').toString('hex').toUpperCase();
    const stream = (await decodedStreams(bytes)).find((s) => s.toUpperCase().includes(hex));
    expect(stream).toMatch(new RegExp(`/${font}-\\d+ 26 Tf`));
  });
}

test('edited existing text lands where it was shown', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.mixed()); // page 1 has /Rotate 90
  await waitForThumbnails(page, 3);
  await waitForPageCanvas(page);
  await page.getByRole('button', { name: 'Edit text' }).click();
  await page.getByRole('button', { name: 'Edit text: Mixed 1 (Rotate 90) body text' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(', revised');
  await page.locator('#input-text-color').evaluate((input) => {
    input.value = '#ff0000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.getByRole('button', { name: 'Edit text', exact: true }).click(); // outlines off
  await page.locator('#page-stage').click({ position: { x: 3, y: 3 } });
  await expect(page.locator('.annotation.is-selected')).toHaveCount(0);
  const onScreen = await overlayInk(page);
  expect(onScreen).not.toBeNull();

  await reopenDownload(page, 3, 0);
  expectSameBox(await canvasInk(page), onScreen);
});

test('text turns with its page when the page is rotated afterwards', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, await files.letter());
  await waitForThumbnails(page, 4);
  await waitForPageCanvas(page);

  await addRedText(page, 'Turn with me');
  await page.getByRole('button', { name: 'Rotate page right' }).click();
  await waitForPageCanvas(page);
  const onScreen = await overlayInk(page);
  // Now vertical: taller than wide.
  expect(onScreen.bottom - onScreen.top).toBeGreaterThan(onScreen.right - onScreen.left);

  await reopenDownload(page, 4, 0);
  expectSameBox(await canvasInk(page), onScreen);
});
