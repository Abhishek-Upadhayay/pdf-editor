// Helpers for checking exported PDFs: read text back with PDF.js and look
// inside every object with pdf-lib.
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream } from 'pdf-lib';
import { OPS, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const standardFontDataUrl = fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url));

export async function openWithPdfjs(bytes) {
  return getDocument({ data: bytes.slice(), standardFontDataUrl, verbosity: 0 }).promise;
}

/** The text of each page, as PDF.js extracts it. */
export async function textByPage(bytes) {
  const pdf = await openWithPdfjs(bytes);
  const result = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    result.push(content.items.map((item) => item.str).join(' '));
  }
  await pdf.loadingTask.destroy();
  return result;
}

/** Each page's rotation as PDF.js reports it. */
export async function rotations(bytes) {
  const pdf = await openWithPdfjs(bytes);
  const result = [];
  for (let i = 1; i <= pdf.numPages; i++) result.push((await pdf.getPage(i)).rotate);
  await pdf.loadingTask.destroy();
  return result;
}

/** All indirect objects of a PDF, parsed by pdf-lib. */
export async function allObjects(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return { doc, objects: doc.context.enumerateIndirectObjects() };
}

/** How many page dictionaries the file contains, in the page tree or not. */
export async function pageDictionaryCount(bytes) {
  const { objects } = await allObjects(bytes);
  return objects.filter(([, obj]) => obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Page')).length;
}

/** Decoded contents of every stream in the file, as latin1 strings. */
export async function decodedStreams(bytes) {
  const { objects } = await allObjects(bytes);
  const out = [];
  for (const [, obj] of objects) {
    if (!(obj instanceof PDFRawStream)) continue;
    const raw = Buffer.from(obj.getContents());
    const filter = obj.dict.get(PDFName.of('Filter'));
    let data = raw;
    if (filter === PDFName.of('FlateDecode')) {
      try {
        data = inflateSync(raw);
      } catch {
        data = raw;
      }
    }
    out.push(data.toString('latin1'));
  }
  return out;
}

/**
 * True if `text` appears anywhere in the file's streams, as a literal string
 * or hex-encoded (pdf-lib writes text as hex strings).
 */
export async function fileContainsText(bytes, text) {
  const hex = Buffer.from(text, 'latin1').toString('hex').toUpperCase();
  const streams = await decodedStreams(bytes);
  return streams.some((s) => s.includes(text) || s.toUpperCase().includes(hex));
}

/**
 * The lines of text on a page as PDF.js reads them, top to bottom: items on
 * the same baseline, left to right, spaces included.
 * @returns {Promise<Array<{ y: number, text: string, left: number, right: number, items: object[] }>>}
 */
export async function textLines(bytes, pageIndex = 0) {
  const pdf = await openWithPdfjs(bytes);
  const content = await (await pdf.getPage(pageIndex + 1)).getTextContent();
  await pdf.loadingTask.destroy();
  const lines = [];
  for (const item of content.items) {
    if (!item.str) continue;
    const y = item.transform[5];
    // Marks raised or lowered by the shaper stay on their line.
    let line = lines.find((l) => Math.abs(l.y - y) < 0.3 * (item.height || 1));
    if (!line) {
      line = { y, items: [] };
      lines.push(line);
    }
    line.items.push(item);
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map((line) => {
      const items = line.items.sort((a, b) => a.transform[4] - b.transform[4]);
      return {
        y: line.y,
        items,
        text: items.map((i) => i.str).join(''),
        left: Math.min(...items.map((i) => i.transform[4])),
        right: Math.max(...items.map((i) => i.transform[4] + i.width)),
      };
    });
}

/** Text items per page, with their transforms, as PDF.js reports them. */
export async function textItems(bytes) {
  const pdf = await openWithPdfjs(bytes);
  const result = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent();
    result.push(content.items.filter((item) => item.str.trim()).map(({ str, transform, width, fontName }) => ({ str, transform, width, fontName })));
  }
  await pdf.loadingTask.destroy();
  return result;
}

const multiply = ([a, b, c, d, e, f], [a2, b2, c2, d2, e2, f2]) => [
  a2 * a + c2 * b,
  b2 * a + d2 * b,
  a2 * c + c2 * d,
  b2 * c + d2 * d,
  a2 * e + c2 * f + e2,
  b2 * e + d2 * f + f2,
];

/**
 * Where images are painted on each page: the corners of the image's unit
 * square in PDF user space, found by replaying the page's operator list.
 */
export async function imagePlacements(bytes) {
  const pdf = await openWithPdfjs(bytes);
  const result = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const { fnArray, argsArray } = await page.getOperatorList();
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const placements = [];
    fnArray.forEach((fn, index) => {
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
      // PDF.js gives `cm` as transform(a, b, c, d, e, f): new CTM = M × CTM.
      else if (fn === OPS.transform) ctm = multiply(argsArray[index], ctm);
      else if (fn === OPS.paintImageXObject) {
        const at = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
        placements.push({ bottomLeft: at(0, 0), bottomRight: at(1, 0), topLeft: at(0, 1) });
      }
    });
    result.push(placements);
  }
  await pdf.loadingTask.destroy();
  return result;
}

/** Number of image XObjects in the file (an image with alpha counts twice). */
export async function imageObjectCount(bytes) {
  const { objects } = await allObjects(bytes);
  return objects.filter(([, obj]) => obj?.dict?.get(PDFName.of('Subtype')) === PDFName.of('Image')).length;
}

/**
 * The images in a PDF (not their soft masks), decoded to RGB: JPEG through
 * @napi-rs/canvas, Flate-compressed RGB or gray as written by pdf-lib.
 * @returns {Promise<Array<{ width: number, height: number, filter: string, rgb: (x: number, y: number) => number[] }>>}
 */
export async function decodedImages(bytes) {
  const { loadImage, createCanvas } = await import('@napi-rs/canvas');
  const { objects } = await allObjects(bytes);
  const masks = new Set(objects.map(([, o]) => o?.dict?.get(PDFName.of('SMask'))).filter(Boolean).map(String));
  const out = [];
  for (const [ref, obj] of objects) {
    if (!(obj instanceof PDFRawStream) || obj.dict.get(PDFName.of('Subtype')) !== PDFName.of('Image') || masks.has(String(ref))) continue;
    const width = obj.dict.lookup(PDFName.of('Width')).asNumber();
    const height = obj.dict.lookup(PDFName.of('Height')).asNumber();
    const filter = String(obj.dict.get(PDFName.of('Filter')) ?? '');
    let rgb;
    if (filter === '/DCTDecode') {
      const image = await loadImage(Buffer.from(obj.getContents()));
      const canvas = createCanvas(width, height);
      canvas.getContext('2d').drawImage(image, 0, 0);
      const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
      rgb = (x, y) => [data[(y * width + x) * 4], data[(y * width + x) * 4 + 1], data[(y * width + x) * 4 + 2]];
    } else {
      const data = inflateSync(Buffer.from(obj.getContents()));
      const space = String(obj.dict.get(PDFName.of('ColorSpace')));
      const channels = space === '/DeviceGray' ? 1 : 3;
      rgb = (x, y) => {
        const i = (y * width + x) * channels;
        return channels === 1 ? [data[i], data[i], data[i]] : [data[i], data[i + 1], data[i + 2]];
      };
    }
    out.push({ width, height, filter, ref: String(ref), rgb });
  }
  return out;
}

/** The darkest pixel value (0–255, averaged over RGB) in a rectangle of an image. */
export function darkest(image, [x0, y0, x1, y1]) {
  let min = 255;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const [r, g, b] = image.rgb(x, y);
      min = Math.min(min, (r + g + b) / 3);
    }
  }
  return min;
}

/** Link destinations per output page: index of the target page, or null. */
export async function linkTargets(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const refs = doc.getPages().map((p) => p.ref);
  return doc.getPages().map((page) => {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!(annots instanceof PDFArray)) return [];
    const targets = [];
    for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookup(i, PDFDict);
      if (annot.get(PDFName.of('Subtype')) !== PDFName.of('Link')) continue;
      const dest = annot.lookup(PDFName.of('Dest'));
      const target = dest instanceof PDFArray ? dest.get(0) : null;
      targets.push(target instanceof PDFRef ? refs.indexOf(target) : null);
    }
    return targets;
  });
}

/** Every dictionary in a file, direct ones inside others included. */
export function allDictionaries(doc) {
  const found = [];
  const seen = new Set();
  const stack = doc.context.enumerateIndirectObjects().map(([, obj]) => obj);
  while (stack.length) {
    let obj = stack.pop();
    if (obj instanceof PDFRef || seen.has(obj)) continue;
    seen.add(obj);
    if (obj instanceof PDFStream) obj = obj.dict;
    if (obj instanceof PDFDict) {
      found.push(obj);
      for (const [, value] of obj.entries()) stack.push(value);
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) stack.push(obj.get(i));
    }
  }
  return found;
}

/**
 * The actions a PDF holds anywhere (their /S types, sorted), the addresses
 * of its URI actions, and whether it has trigger dictionaries (/AA), an
 * /OpenAction or named scripts.
 */
export async function activeContent(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const dicts = allDictionaries(doc);
  const S = PDFName.of('S');
  const actions = dicts.filter((dict) => dict.get(S) instanceof PDFName);
  return {
    doc,
    dicts,
    actionTypes: actions.map((a) => a.get(S).decodeText()).sort(),
    uris: actions.filter((a) => a.get(S) === PDFName.of('URI')).map((a) => a.lookup(PDFName.of('URI')).decodeText()).sort(),
    triggers: dicts.some((dict) => dict.has(PDFName.of('AA'))),
    openAction: dicts.some((dict) => dict.has(PDFName.of('OpenAction'))),
    namedScripts: dicts.some((dict) => dict.has(PDFName.of('JavaScript'))),
  };
}
