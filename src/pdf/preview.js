import { PDFDocument } from 'pdf-lib';
import { removeUnreachableObjects, rewireStrayPageReferences, tagSourcePages } from './hygiene.js';
import { applyPageEdits, contentKey } from './page-edits.js';
import { PDFJS_DOCUMENT_OPTIONS, pdfjsLib } from './pdfjs.js';

/**
 * Pages whose existing text was edited are shown from a one-page copy with
 * the original characters removed, made exactly as the download makes it.
 * That keeps the screen honest: what you see is what the file will contain.
 * Copies are cached per page and rebuilt when its edits change.
 */
export function createPreviewCache({ getSource, cleanImage }) {
  /** @type {Map<string, { key: string, doc: Promise<any> }>} */
  const entries = new Map();

  async function build(source, page) {
    const doc = await PDFDocument.create({ updateMetadata: false });
    tagSourcePages(source.pdflibDoc, source.id);
    const [copy] = await doc.copyPages(source.pdflibDoc, [page.sourceIndex]);
    doc.addPage(copy);
    await applyPageEdits(doc, copy, page, { source, cleanImage });
    rewireStrayPageReferences(doc);
    await doc.flush();
    removeUnreachableObjects(doc);
    const bytes = await doc.save({ useObjectStreams: false, addDefaultPage: false });
    return pdfjsLib.getDocument({ ...PDFJS_DOCUMENT_OPTIONS, data: bytes }).promise;
  }

  function release(entry) {
    entry.doc.then((doc) => doc.loadingTask.destroy()).catch(() => {});
  }

  return {
    /** The PDF.js page to render for a model page. */
    async getPage(page) {
      const source = getSource(page.sourceId);
      if (!source) throw new Error(`Document ${page.sourceId} is closed.`);
      const key = contentKey(page);
      let entry = entries.get(page.id);
      if (!key) {
        // Every edit on the page was restored: back to the original.
        if (entry) {
          release(entry);
          entries.delete(page.id);
        }
        return source.pdfjsDoc.getPage(page.sourceIndex + 1);
      }

      if (entry?.key !== key) {
        if (entry) release(entry);
        entry = { key, doc: build(source, page) };
        entries.set(page.id, entry);
      }
      try {
        return (await entry.doc).getPage(1);
      } catch (error) {
        // Show the original rather than nothing; the download reports the error.
        console.error('Could not prepare the edited page', error);
        return source.pdfjsDoc.getPage(page.sourceIndex + 1);
      }
    },

    /** Drops copies of pages that no longer exist. */
    prune(pageIds) {
      for (const [id, entry] of entries) {
        if (!pageIds.has(id)) {
          release(entry);
          entries.delete(id);
        }
      }
    },
  };
}
