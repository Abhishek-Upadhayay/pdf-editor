import { PDFDocument } from 'pdf-lib';
import { PDFJS_DOCUMENT_OPTIONS, pdfjsLib } from './pdfjs.js';
import { UserFacingError, assertNotEncrypted, assertNotTooLarge, describeLoadError, looksLikePdf } from './validate.js';

/**
 * Reads a PDF file and loads it twice: with PDF.js for rendering and with
 * pdf-lib for writing the output later. Loading with pdf-lib now, rather than
 * at download time, means files it can't handle are rejected up front.
 *
 * @param {File} file
 * @param {string} id
 * @returns {Promise<{
 *   id: string, name: string, pdfjsDoc: any, pdflibDoc: PDFDocument,
 *   pages: { width: number, height: number, rotation: number }[]
 * }>}
 */
export async function loadPdfFile(file, id) {
  assertNotTooLarge(file);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!looksLikePdf(bytes)) {
    throw new UserFacingError(`“${file.name}” isn't a PDF file.`);
  }

  // PDF.js transfers (detaches) the buffer it receives to its worker, so it
  // gets a copy and pdf-lib keeps the original.
  const loadingTask = pdfjsLib.getDocument({ ...PDFJS_DOCUMENT_OPTIONS, data: bytes.slice() });

  let pdfjsDoc;
  let pdflibDoc;
  try {
    [pdfjsDoc, pdflibDoc] = await Promise.all([
      loadingTask.promise,
      PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true }).then((doc) => {
        assertNotEncrypted(doc, file.name);
        return doc;
      }),
    ]);
  } catch (error) {
    loadingTask.destroy();
    throw describeLoadError(error, file.name);
  }

  try {
    if (pdfjsDoc.numPages === 0) {
      throw new UserFacingError(`“${file.name}” has no pages.`);
    }
    // Both libraries must agree on the page list, or the output would contain
    // different pages than the ones shown.
    if (pdfjsDoc.numPages !== pdflibDoc.getPageCount()) {
      throw new UserFacingError(
        `“${file.name}” has a damaged page list and can't be edited safely.`,
      );
    }

    const pages = await Promise.all(
      Array.from({ length: pdfjsDoc.numPages }, async (_, i) => {
        const page = await pdfjsDoc.getPage(i + 1);
        const [x1, y1, x2, y2] = page.view;
        return { width: x2 - x1, height: y2 - y1, rotation: page.rotate };
      }),
    );

    return { id, name: file.name, pdfjsDoc, pdflibDoc, pages };
  } catch (error) {
    await loadingTask.destroy();
    throw describeLoadError(error, file.name);
  }
}
