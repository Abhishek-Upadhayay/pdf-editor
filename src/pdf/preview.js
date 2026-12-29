import { PDFDocument } from 'pdf-lib';
import { eraseTextRegions } from './edit-text.js';
import { removeUnreachableObjects, rewireStrayPageReferences, tagSourcePages } from './hygiene.js';
import { PDFJS_DOCUMENT_OPTIONS, pdfjsLib } from './pdfjs.js';

/** Regions of existing text that a page's edits erase. */
export function erasedRegions(page) {
  return page.annotations.filter((a) => a.replaces).map((a) => a.replaces.region);
}

/** Changes whenever what a page's canvas shows changes. */
export function contentKey(page) {
  const regions = erasedRegions(page);
  return regions.length ? JSON.stringify(regions) : '';
}

/**
 * Pages whose existing text was edited are shown from a one-page copy with
 * the original characters removed, made exactly as the download makes it.
 * That keeps the screen honest: what you see is what the file will contain.
 * Copies are cached per page and rebuilt when its edits change.
 */
export function createPreviewCache({ getSource }) {
  /** @type {Map<string, { key: string, doc: Promise<any> }>} */
  const entries = new Map();

  async function build(source, sourceIndex, regions) {
    const doc = await PDFDocument.create({ updateMetadata: false });
    tagSourcePages(source.pdflibDoc, source.id);
    const [copy] = await doc.copyPages(source.pdflibDoc, [sourceIndex]);
    doc.addPage(copy);
    eraseTextRegions(doc, copy, regions);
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
        entry = { key, doc: build(source, page.sourceIndex, erasedRegions(page)) };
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
