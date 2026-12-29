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

/** Size of the page as displayed, after rotation, in points. */
export function displaySize(page) {
  const sideways = page.rotation === 90 || page.rotation === 270;
  return sideways
    ? { width: page.height, height: page.width }
    : { width: page.width, height: page.height };
}
