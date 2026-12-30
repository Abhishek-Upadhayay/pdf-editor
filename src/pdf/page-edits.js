import { editPageContent } from './edit-text.js';

/**
 * Edits to a page's existing content, collected from its annotations:
 * text to erase (`replaces.region`) and image areas to clean
 * (`replaces.image`). The download and the on-screen preview both apply
 * them with applyPageEdits(), so they can't disagree.
 */

/** Regions of existing text that a page's edits erase. */
export function erasedRegions(page) {
  return page.annotations.filter((a) => a.replaces?.region).map((a) => a.replaces.region);
}

/**
 * Image areas to clean, grouped by image draw: [{ path, boxes, cores }].
 * `cores[i]` is the text's own box inside `boxes[i]` (null if unknown).
 */
export function imageCleanings(page) {
  const groups = new Map();
  for (const annotation of page.annotations) {
    const image = annotation.replaces?.image;
    if (!image) continue;
    const key = image.path.join('/');
    if (!groups.has(key)) groups.set(key, { path: image.path, boxes: [], cores: [] });
    groups.get(key).boxes.push(image.box);
    groups.get(key).cores.push(image.core ?? null);
  }
  return [...groups.values()];
}

/** Changes whenever what a page's canvas shows changes. */
export function contentKey(page) {
  const regions = erasedRegions(page);
  const images = imageCleanings(page);
  return regions.length || images.length ? JSON.stringify({ regions, images }) : '';
}

/**
 * Applies a model page's content edits to its copy `pdfPage` in `doc`.
 * @param {(request: { source: object, sourceIndex: number, path: number[], boxes: number[][], cores: Array<number[] | null> }) =>
 *   Promise<{ bytes: Uint8Array, type: 'png' | 'jpeg' }>} [cleanImage] - makes the
 *   edited copy of an image; needed only when images are edited
 */
export async function applyPageEdits(doc, pdfPage, page, { source, cleanImage } = {}) {
  const regions = erasedRegions(page);
  const images = [];
  for (const { path, boxes, cores } of imageCleanings(page)) {
    if (!cleanImage) throw new Error('Editing text in images needs an image cleaner.');
    const cleaned = await cleanImage({ source, sourceIndex: page.sourceIndex, path, boxes, cores });
    const embedded = cleaned.type === 'jpeg' ? await doc.embedJpg(cleaned.bytes) : await doc.embedPng(cleaned.bytes);
    images.push({ path, ref: embedded.ref });
  }
  return editPageContent(doc, pdfPage, { regions, images });
}
