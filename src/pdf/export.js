import { PDFDocument, degrees } from 'pdf-lib';
import { bottomLeftCorner } from '../geometry.js';
import { DEFAULT_TEXT_METRICS, metricsFor } from '../text.js';
import { standardCatalog } from '../text/catalog.js';
import { createTextWriter } from './draw-text.js';
import { applyPageEdits } from './page-edits.js';
import {
  removeActiveContent,
  removeUnreachableObjects,
  rewireStrayPageReferences,
  sourceTagKey,
  tagSourcePages,
} from './hygiene.js';

/**
 * Builds the output PDF from the document model.
 *
 * @param {object} doc
 * @param {Array<{ sourceId: string, sourceIndex: number, rotation: number, annotations: object[] }>} doc.pages
 * @param {Map<string, { pdflibDoc: PDFDocument }>} doc.sources
 * @param {Map<string, { bytes: Uint8Array }>} [doc.images] - PNG images by id
 * @param {object} [doc.textMetrics] - as measured on screen: one
 *   { lineHeight, baseline } for every font, or an object keyed by font name
 * @param {Function} [doc.cleanImage] - makes edited copies of images whose
 *   text was changed (see page-edits.js)
 * @param {{ catalog: object, getFont: (file: string) => Promise<any> }} [doc.fonts] - the
 *   fonts text can use (see text/catalog.js); standard fonts only if omitted
 * @returns {Promise<{ bytes: Uint8Array, replacedCharacters: number }>}
 */
export async function buildPdf({
  pages,
  sources,
  images = new Map(),
  textMetrics = DEFAULT_TEXT_METRICS,
  cleanImage,
  fonts = { catalog: standardCatalog(), getFont: () => Promise.reject(new Error('No fonts available.')) },
}) {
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

  const drawing = createAnnotationDrawer(out, { images, textMetrics, fonts });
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
    // Existing text that was edited: remove the original characters (and
    // clean text out of images) before drawing the replacements.
    await applyPageEdits(out, pdfPage, page, { source: sources.get(page.sourceId), cleanImage });
    for (const annotation of page.annotations) await drawing.draw(pdfPage, annotation);
  }

  await drawing.finish();
  // No scripts or actions that open files: the output is safe to share.
  removeActiveContent(out);
  rewireStrayPageReferences(out);
  await out.flush();
  removeUnreachableObjects(out);
  return { bytes: await out.save(), replacedCharacters: drawing.replacedCharacters };
}

/**
 * Draws annotations onto pages of `out`. Fonts and images are embedded
 * once, on first use, however often they appear. Annotations become part of
 * the page content (they are "flattened"), so every PDF viewer shows them.
 */
function createAnnotationDrawer(out, { images, textMetrics, fonts }) {
  const writer = createTextWriter(out, fonts);
  const embeddedImages = new Map();
  let replacedCharacters = 0;

  async function drawImage(pdfPage, annotation) {
    const image = images.get(annotation.imageId);
    if (!image) throw new Error(`Missing image ${annotation.imageId}.`);
    if (!embeddedImages.has(image.id)) embeddedImages.set(image.id, await out.embedPng(image.bytes));
    const corner = bottomLeftCorner(annotation);
    pdfPage.drawImage(embeddedImages.get(image.id), {
      x: corner.x,
      y: corner.y,
      width: annotation.width,
      height: annotation.height,
      rotate: degrees(annotation.rotation),
    });
  }

  return {
    get replacedCharacters() {
      return replacedCharacters;
    },
    async draw(pdfPage, annotation) {
      if (annotation.type === 'text') {
        if (!annotation.text.trim()) return;
        replacedCharacters += await writer.draw(pdfPage, annotation, metricsFor(textMetrics, annotation.font));
      } else if (annotation.type === 'image') {
        await drawImage(pdfPage, annotation);
      }
    },
    finish: () => writer.finish(),
  };
}

/** Longest name kept, in characters: file systems allow about 255 bytes. */
const MAX_NAME = 120;

/**
 * "report.pdf" -> "report-edited.pdf", named after the first page's file.
 * Characters file systems reject or treat specially (path separators,
 * control characters, reserved punctuation, bidi controls that can disguise
 * an extension) become "_"; leading dots and trailing dots and spaces go.
 */
export function outputFileName(pages, sources) {
  const name = sources.get(pages[0]?.sourceId)?.name ?? 'document.pdf';
  const base = [...name.replace(/\.pdf$/i, '')]
    .map((ch) => (/[\p{Cc}\p{Cf}<>:"/\\|?*]/u.test(ch) ? '_' : ch))
    .join('')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, MAX_NAME)
    .trim();
  return `${base || 'document'}-edited.pdf`;
}
