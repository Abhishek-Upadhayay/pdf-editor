import { PDFDocument, degrees } from 'pdf-lib';
import {
  removeUnreachableObjects,
  rewireStrayPageReferences,
  sourceTagKey,
  tagSourcePages,
} from './hygiene.js';

/**
 * Builds the output PDF from the document model.
 *
 * @param {object} doc
 * @param {Array<{ sourceId: string, sourceIndex: number, rotation: number }>} doc.pages
 * @param {Map<string, { pdflibDoc: PDFDocument }>} doc.sources
 * @returns {Promise<Uint8Array>}
 */
export async function buildPdf({ pages, sources }) {
  if (pages.length === 0) throw new Error('The document has no pages to save.');

  const out = await PDFDocument.create();

  // One copyPages() call per source, so resources shared between its pages
  // (fonts, images) are copied once.
  const wanted = new Map(); // sourceId -> unique source indices
  for (const page of pages) {
    if (!wanted.has(page.sourceId)) wanted.set(page.sourceId, new Set());
    wanted.get(page.sourceId).add(page.sourceIndex);
  }
  const copies = new Map(); // tag -> copied PDFPage
  for (const [sourceId, indexSet] of wanted) {
    const source = sources.get(sourceId);
    if (!source) throw new Error(`Missing source document ${sourceId}.`);
    tagSourcePages(source.pdflibDoc, sourceId);
    const indices = [...indexSet];
    const copied = await out.copyPages(source.pdflibDoc, indices);
    indices.forEach((index, i) => copies.set(sourceTagKey(sourceId, index), copied[i]));
  }

  const used = new Set();
  for (const page of pages) {
    const tag = sourceTagKey(page.sourceId, page.sourceIndex);
    let pdfPage = copies.get(tag);
    if (used.has(tag)) {
      // The same source page appears twice: it needs its own page object.
      [pdfPage] = await out.copyPages(sources.get(page.sourceId).pdflibDoc, [page.sourceIndex]);
    }
    used.add(tag);
    out.addPage(pdfPage);
    pdfPage.setRotation(degrees(page.rotation));
  }

  rewireStrayPageReferences(out);
  await out.flush();
  removeUnreachableObjects(out);
  return out.save();
}

/** "report.pdf" -> "report-edited.pdf", named after the first page's file. */
export function outputFileName(pages, sources) {
  const name = sources.get(pages[0]?.sourceId)?.name ?? 'document.pdf';
  const base = name.replace(/\.pdf$/i, '') || 'document';
  return `${base}-edited.pdf`;
}
