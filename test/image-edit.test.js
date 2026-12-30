import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { editPageContent } from '../src/pdf/edit-text.js';
import { buildPdf } from '../src/pdf/export.js';
import { removeUnreachableObjects } from '../src/pdf/hygiene.js';
import { layoutPageText } from '../src/pdf/text-layout.js';
import { encodePng } from './fixtures.js';
import { SCAN, makeScanImage, makeScannedPdf } from './image-fixtures.js';
import { decodedImages, imagePlacements, textItems } from './pdf-inspect.js';

/** A solid-color PNG. */
function solidPng(width, height, rgb) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([...rgb, 255], i * 4);
  return encodePng(width, height, rgba);
}

async function save(doc) {
  await doc.flush();
  removeUnreachableObjects(doc);
  return doc.save();
}

describe('image draws in the page layout', () => {
  it('records where each image is drawn', async () => {
    const doc = await PDFDocument.load(await makeScannedPdf());
    const { images } = layoutPageText(doc.getPage(0));
    expect(images).toHaveLength(1);
    const [scan] = images;
    expect([scan.width, scan.height]).toEqual([SCAN.width, SCAN.height]);
    expect(scan.ctm.map((v) => Math.round(v))).toEqual([612, 0, 0, 792, 0, 0]);
    expect(scan.path).toHaveLength(1);
    expect(scan.isMask).toBe(false);
  });

  it('follows images into form XObjects', async () => {
    const inner = await PDFDocument.load(await makeScannedPdf());
    const doc = await PDFDocument.create();
    const [embedded] = await doc.embedPdf(await inner.save());
    doc.addPage([612, 792]).drawPage(embedded, { x: 100, y: 100, xScale: 0.5, yScale: 0.5 });
    const loaded = await PDFDocument.load(await doc.save());
    const { images } = layoutPageText(loaded.getPage(0));
    expect(images).toHaveLength(1);
    expect(images[0].path).toHaveLength(2);
    expect(images[0].ctm.map((v) => Math.round(v))).toEqual([306, 0, 0, 396, 100, 100]);
  });
});

describe('editPageContent with images', () => {
  it('draws another image in place of the original, which leaves the file', async () => {
    const doc = await PDFDocument.load(await makeScannedPdf());
    const page = doc.getPage(0);
    const [scan] = layoutPageText(page).images;
    const replacement = await doc.embedPng(solidPng(50, 40, [255, 0, 0]));
    const result = editPageContent(doc, page, { images: [{ path: scan.path, ref: replacement.ref }] });
    expect(result.replacedImages).toBe(1);

    const bytes = await save(doc);
    const images = await decodedImages(bytes);
    expect(images.map((i) => [i.width, i.height])).toEqual([[50, 40]]);
    // Drawn where the scan was: the whole page.
    const [[placement]] = await imagePlacements(bytes);
    expect(placement.topLeft.map(Math.round)).toEqual([0, 792]);
    expect(placement.bottomRight.map(Math.round)).toEqual([612, 0]);
  });

  it('only changes the page it edits when an image is shared', async () => {
    const doc = await PDFDocument.create();
    const image = await doc.embedPng(makeScanImage({}));
    for (let i = 0; i < 2; i++) doc.addPage([612, 792]).drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
    const loaded = await PDFDocument.load(await doc.save());
    const [scan] = layoutPageText(loaded.getPage(0)).images;
    const replacement = await loaded.embedPng(solidPng(10, 10, [0, 0, 255]));
    editPageContent(loaded, loaded.getPage(0), { images: [{ path: scan.path, ref: replacement.ref }] });

    const bytes = await save(loaded);
    const sizes = (await decodedImages(bytes)).map((i) => i.width).sort((a, b) => a - b);
    expect(sizes).toEqual([10, SCAN.width]); // page 2 still uses the original
    const placements = await imagePlacements(bytes);
    expect(placements.map((p) => p.length)).toEqual([1, 1]);
  });
});

describe('buildPdf with text edited in an image', () => {
  it('uses the cleaned image and draws the new text', async () => {
    const bytes = await makeScannedPdf();
    const sources = new Map([['s', { id: 's', name: 'scan.pdf', pdflibDoc: await PDFDocument.load(bytes) }]]);
    const [scan] = layoutPageText(sources.get('s').pdflibDoc.getPage(0)).images;
    const requests = [];
    const cleanImage = async (request) => {
      requests.push(request);
      return { bytes: solidPng(30, 30, [255, 255, 255]), type: 'png' };
    };
    const annotation = {
      id: 't', type: 'text', x: 72, y: 500, rotation: 0, text: 'New total', fontSize: 20, color: '#000000', font: 'Helvetica',
      replaces: { text: 'Total due: 1,250.00', image: { path: scan.path, box: [0.1, 0.3, 0.5, 0.4] } },
    };
    const pages = [{ sourceId: 's', sourceIndex: 0, rotation: 0, annotations: [annotation] }];
    const out = await buildPdf({ pages, sources, cleanImage });

    expect(requests).toEqual([{ source: sources.get('s'), sourceIndex: 0, path: scan.path, boxes: [[0.1, 0.3, 0.5, 0.4]], cores: [null] }]);
    expect((await decodedImages(out.bytes)).map((i) => i.width)).toEqual([30]);
    expect((await textItems(out.bytes))[0].map((i) => i.str)).toEqual(['New total']);
  });

  it('asks for every edited box of an image at once', async () => {
    const bytes = await makeScannedPdf();
    const sources = new Map([['s', { id: 's', name: 'scan.pdf', pdflibDoc: await PDFDocument.load(bytes) }]]);
    const [scan] = layoutPageText(sources.get('s').pdflibDoc.getPage(0)).images;
    const box = (top) => [0.1, top, 0.5, top + 0.05];
    const text = (id, top) => ({
      id, type: 'text', x: 72, y: 500, rotation: 0, text: id, fontSize: 12, color: '#000000',
      replaces: { text: id, image: { path: scan.path, box: box(top) } },
    });
    const requests = [];
    const cleanImage = async (request) => {
      requests.push(request.boxes);
      return { bytes: solidPng(4, 4, [255, 255, 255]), type: 'png' };
    };
    await buildPdf({ pages: [{ sourceId: 's', sourceIndex: 0, rotation: 0, annotations: [text('a', 0.2), text('b', 0.6)] }], sources, cleanImage });
    expect(requests).toEqual([[box(0.2), box(0.6)]]);
  });

  it('needs an image cleaner for such edits', async () => {
    const bytes = await makeScannedPdf();
    const sources = new Map([['s', { id: 's', name: 'scan.pdf', pdflibDoc: await PDFDocument.load(bytes) }]]);
    const annotation = { id: 't', type: 'text', x: 0, y: 0, rotation: 0, text: 'x', fontSize: 12, color: '#000000', replaces: { text: 'y', image: { path: [0], box: [0, 0, 1, 1] } } };
    await expect(buildPdf({ pages: [{ sourceId: 's', sourceIndex: 0, rotation: 0, annotations: [annotation] }], sources }))
      .rejects.toThrow(/image cleaner/);
  });
});

describe('scanned PDF fixtures', () => {
  it('have a picture of the text, and optionally invisible text over it', async () => {
    const plain = await makeScannedPdf();
    expect(await textItems(plain)).toEqual([[]]);
    const searchable = await makeScannedPdf({ textLayer: true });
    expect((await textItems(searchable))[0].map((i) => i.str)).toEqual(['INVOICE 2024-117', 'Total due: 1,250.00', 'Thank you for your business']);
    const doc = await PDFDocument.load(searchable);
    expect(doc.getPage(0).node.Resources().lookup(PDFName.of('XObject'))).toBeTruthy();
  });
});
