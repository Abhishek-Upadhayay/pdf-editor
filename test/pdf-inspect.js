// Helpers for checking exported PDFs: read text back with PDF.js and look
// inside every object with pdf-lib.
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';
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
