/**
 * Pure operations on the document model. Every function returns new arrays
 * and objects instead of mutating, so the UI can detect changes by reference.
 *
 * Page:   { id, sourceId, sourceIndex, rotation, width, height, annotations }
 *   width/height: size of the unrotated, cropped page in PDF points.
 *   rotation: absolute page rotation in degrees (0, 90, 180 or 270).
 */

let counter = 0;

/** Short unique id. A counter instead of crypto.randomUUID(), which is
 *  missing on plain-HTTP origins other than localhost. */
export function nextId(prefix) {
  counter += 1;
  return `${prefix}${counter}`;
}

/** Normalizes any multiple of 90 into 0, 90, 180 or 270. */
export function normalizeRotation(degrees) {
  return ((Math.round(degrees / 90) * 90) % 360 + 360) % 360;
}

/**
 * Creates model pages for a loaded source.
 * @param {{ id: string, pages: { width: number, height: number, rotation: number }[] }} source
 */
export function createPagesFromSource(source) {
  return source.pages.map((info, index) => ({
    id: nextId('p'),
    sourceId: source.id,
    sourceIndex: index,
    rotation: normalizeRotation(info.rotation),
    width: info.width,
    height: info.height,
    annotations: [],
  }));
}

/**
 * Moves a page so that it ends up at `toIndex` (clamped to the list).
 * Returns the same array if nothing moves.
 */
export function movePage(pages, pageId, toIndex) {
  const from = pages.findIndex((page) => page.id === pageId);
  if (from === -1) return pages;
  const to = Math.max(0, Math.min(pages.length - 1, toIndex));
  if (from === to) return pages;
  const result = pages.slice();
  const [moved] = result.splice(from, 1);
  result.splice(to, 0, moved);
  return result;
}

/**
 * Rotates a page by `delta` degrees clockwise (PDF /Rotate is clockwise).
 * Annotations are stored in the page's own coordinates, so they turn with it.
 */
export function rotatePage(pages, pageId, delta) {
  return pages.map((page) =>
    page.id === pageId ? { ...page, rotation: normalizeRotation(page.rotation + delta) } : page,
  );
}

/**
 * Removes a page. The last remaining page can't be removed: a PDF needs at
 * least one page, so the same array comes back.
 */
export function deletePage(pages, pageId) {
  if (pages.length <= 1) return pages;
  const result = pages.filter((page) => page.id !== pageId);
  return result.length === pages.length ? pages : result;
}

/**
 * The page to show after `pageId` is deleted: the one that takes its place,
 * or the new last page if it was last.
 */
export function pageAfterDeletion(pages, pageId) {
  const index = pages.findIndex((page) => page.id === pageId);
  const remaining = pages.filter((page) => page.id !== pageId);
  if (remaining.length === 0) return null;
  return remaining[Math.min(Math.max(index, 0), remaining.length - 1)].id;
}

/**
 * Converts a drop position ("insert before item i", 0..length) into the
 * final index of the moved item, which is one less when moving down past
 * its own slot.
 */
export function dropIndexToTarget(fromIndex, insertBefore) {
  return insertBefore > fromIndex ? insertBefore - 1 : insertBefore;
}

// ---------- Annotations ----------
//
// Text:  { id, type: 'text',  x, y, rotation, text, fontSize, color }
// Image: { id, type: 'image', x, y, rotation, width, height, imageId }
// (x, y) is the top-left corner in PDF points; see geometry.js.

/** Adds an annotation to a page. */
export function addAnnotation(pages, pageId, annotation) {
  return pages.map((page) =>
    page.id === pageId ? { ...page, annotations: [...page.annotations, annotation] } : page,
  );
}

/** Finds an annotation by id on any page. */
export function findAnnotation(pages, annotationId) {
  for (const page of pages) {
    const annotation = page.annotations.find((a) => a.id === annotationId);
    if (annotation) return { page, annotation };
  }
  return null;
}

/**
 * Merges `patch` into an annotation. Returns the same array if the
 * annotation doesn't exist or nothing changes.
 */
export function updateAnnotation(pages, annotationId, patch) {
  const found = findAnnotation(pages, annotationId);
  if (!found) return pages;
  const { page, annotation } = found;
  if (Object.entries(patch).every(([key, value]) => annotation[key] === value)) return pages;
  const updated = { ...annotation, ...patch };
  return pages.map((p) =>
    p === page ? { ...p, annotations: p.annotations.map((a) => (a === annotation ? updated : a)) } : p,
  );
}

/** Removes an annotation. Returns the same array if it doesn't exist. */
export function removeAnnotation(pages, annotationId) {
  const found = findAnnotation(pages, annotationId);
  if (!found) return pages;
  return pages.map((p) =>
    p === found.page ? { ...p, annotations: p.annotations.filter((a) => a.id !== annotationId) } : p,
  );
}

/** Size of the page as displayed, after rotation, in points. */
export function displaySize(page) {
  const sideways = page.rotation === 90 || page.rotation === 270;
  return sideways
    ? { width: page.height, height: page.width }
    : { width: page.width, height: page.height };
}
