import { PDFArray, PDFDocument, PDFName, PDFObjectCopier } from 'pdf-lib';
import { formatNumber } from '../pdf/content-stream.js';
import { imageDrawsOf } from '../pdf/edit-text.js';
import { boxToPixels, eraseText } from '../pdf/image-text.js';
import { PDFJS_DOCUMENT_OPTIONS, pdfjsLib } from '../pdf/pdfjs.js';

/**
 * Reads and rewrites the pixels of images in a PDF, in the browser.
 *
 * Decoding goes through PDF.js, which understands every image format and
 * color space a PDF can use (JPEG, JPEG 2000, JBIG2, CCITT fax, indexed,
 * ICC, soft masks...): the image is drawn alone, at its own resolution, on
 * a page the size of the image.
 */

/** Decodes the pixels of one image draw. */
export async function decodeImage(sourceDoc, draw) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([draw.width, draw.height]);
  const copy = PDFObjectCopier.for(sourceDoc.context, doc.context).copy(draw.stream);
  page.node.setXObject(PDFName.of('Im0'), doc.context.register(copy));
  // Stencil masks are painted in the fill color they were drawn with.
  const fill = draw.isMask && draw.fill ? `${draw.fill.map(formatNumber).join(' ')} rg ` : '';
  const content = doc.context.flateStream(`q ${fill}${draw.width} 0 0 ${draw.height} 0 0 cm /Im0 Do Q`);
  page.node.set(PDFName.of('Contents'), doc.context.obj([doc.context.register(content)]));
  const bytes = await doc.save({ useObjectStreams: false });

  const pdf = await pdfjsLib.getDocument({ ...PDFJS_DOCUMENT_OPTIONS, data: bytes }).promise;
  try {
    const pdfPage = await pdf.getPage(1);
    const canvas = document.createElement('canvas');
    canvas.width = draw.width;
    canvas.height = draw.height;
    await pdfPage.render({ canvas, viewport: pdfPage.getViewport({ scale: 1 }), background: 'rgba(0,0,0,0)' }).promise;
    const pixels = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, draw.width, draw.height);
    canvas.width = 0;
    canvas.height = 0;
    return pixels;
  } finally {
    pdf.loadingTask.destroy();
  }
}

/** JPEG for opaque photo-like images (as they were stored), PNG otherwise. */
function outputType(draw) {
  const dict = draw.stream.dict;
  const filter = dict.lookup(PDFName.of('Filter'));
  const filters = filter instanceof PDFArray ? filter.asArray().map((f) => f.toString()) : [String(filter ?? '')];
  const photographic = filters.some((f) => /DCTDecode|JPXDecode/.test(f));
  const transparent = draw.isMask || dict.has(PDFName.of('SMask')) || dict.has(PDFName.of('Mask')) || dict.has(PDFName.of('SMaskInData'));
  return photographic && !transparent ? 'jpeg' : 'png';
}

async function encode(pixels, type) {
  const canvas = document.createElement('canvas');
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  canvas.getContext('2d').putImageData(pixels, 0, 0);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type === 'jpeg' ? 'image/jpeg' : 'image/png', 0.92));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('The edited image could not be encoded.');
  return new Uint8Array(await blob.arrayBuffer());
}

/** A small cache that forgets the oldest entries. */
function lru(limit) {
  const map = new Map();
  return {
    get(key, make) {
      if (map.has(key)) {
        const value = map.get(key);
        map.delete(key);
        map.set(key, value);
        return value;
      }
      const value = make();
      map.set(key, value);
      Promise.resolve(value).catch(() => map.delete(key));
      while (map.size > limit) map.delete(map.keys().next().value);
      return value;
    },
  };
}

/**
 * Makes edited copies of images: the original pixels with the text in the
 * given boxes taken out (see eraseText). Decoded originals and results are
 * cached, since the preview and the download ask for the same images.
 */
export function createImageCleaner() {
  const decoded = lru(3); // full-resolution pixels are large
  const cleaned = lru(8);

  function drawAt(source, sourceIndex, path) {
    const key = path.join('/');
    return imageDrawsOf(source.pdflibDoc.getPage(sourceIndex)).find((d) => d.path.join('/') === key) ?? null;
  }

  function pixels(source, sourceIndex, draw) {
    return decoded.get(`${source.id}:${sourceIndex}:${draw.path.join('/')}`, () => decodeImage(source.pdflibDoc, draw));
  }

  async function cleanImage({ source, sourceIndex, path, boxes, cores = [] }) {
    const key = `${source.id}:${sourceIndex}:${path.join('/')}:${JSON.stringify([boxes, cores])}`;
    return cleaned.get(key, async () => {
      const draw = drawAt(source, sourceIndex, path);
      if (!draw) throw new Error('The edited image is no longer on its page.');
      const original = await pixels(source, sourceIndex, draw);
      const copy = new ImageData(new Uint8ClampedArray(original.data), original.width, original.height);
      const { width, height } = copy;
      boxes.forEach((box, i) => {
        const rect = boxToPixels(box, width, height);
        eraseText(copy.data, width, height, rect, cores[i] ? boxToPixels(cores[i], width, height) : rect);
      });
      const type = outputType(draw);
      return { bytes: await encode(copy, type), type };
    });
  }

  return { cleanImage, pixels, drawAt };
}
