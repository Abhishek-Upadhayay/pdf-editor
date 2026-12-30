/**
 * Coordinate helpers for annotations.
 *
 * Annotations live in PDF user space (points, y axis up) of the unrotated
 * page. An annotation's (x, y) is the top-left corner of its box and its
 * `rotation` is counterclockwise degrees. New annotations get the page's
 * rotation, which makes them upright on screen; rotating the page later
 * turns them with it.
 */

const EXACT = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] };

const mod360 = (degrees) => ((degrees % 360) + 360) % 360;

/** [cos, sin] of an angle in degrees, exact for multiples of 90. */
export function cosSin(degrees) {
  const angle = mod360(degrees);
  if (EXACT[angle]) return EXACT[angle];
  const radians = (angle * Math.PI) / 180;
  return [Math.cos(radians), Math.sin(radians)];
}

/**
 * Moves from `origin` by `along` units in the annotation's reading direction
 * and `down` units toward its bottom edge.
 * @param {{ x: number, y: number }} origin
 * @param {number} rotation - counterclockwise degrees in PDF space
 */
export function offsetAlongAxes(origin, rotation, along, down) {
  const [c, s] = cosSin(rotation);
  return { x: origin.x + along * c + down * s, y: origin.y + along * s - down * c };
}

/** Bottom-left corner of a box, which is where pdf-lib anchors images. */
export function bottomLeftCorner({ x, y, rotation, height }) {
  return offsetAlongAxes({ x, y }, rotation, 0, height);
}

/**
 * Start of the baseline of text line `lineIndex`, which is where pdf-lib's
 * drawText() anchors text.
 * @param {{ lineHeight: number, baseline: number }} metrics - in em
 */
export function textLineOrigin({ x, y, rotation, fontSize }, lineIndex, { lineHeight, baseline }) {
  return offsetAlongAxes({ x, y }, rotation, 0, (lineIndex * lineHeight + baseline) * fontSize);
}

/**
 * CSS rotation (clockwise degrees) of an annotation on a page displayed at
 * `pageRotation`. PDF /Rotate turns the page clockwise; the annotation's own
 * rotation is counterclockwise.
 */
export function screenRotation(annotationRotation, pageRotation) {
  return mod360(pageRotation - annotationRotation);
}

/** CSS pixels per PDF unit for a PDF.js viewport, whatever its rotation. */
export function viewportScale(viewport) {
  const [a, b] = viewport.transform;
  return Math.hypot(a, b);
}

/**
 * Corner offsets of a box after a CSS rotation around its top-left corner.
 * @returns {Array<[number, number]>}
 */
function rotatedCorners({ width, height }, rotation) {
  const [c, s] = cosSin(rotation);
  return [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ].map(([px, py]) => [px * c - py * s, px * s + py * c]);
}

/**
 * Largest factor a box can be scaled by, around its fixed top-left corner,
 * while staying inside `bounds`.
 */
export function maxScaleWithinBounds({ left, top }, size, rotation, bounds) {
  let limit = Infinity;
  for (const [cx, cy] of rotatedCorners(size, rotation)) {
    if (cx > 0) limit = Math.min(limit, (bounds.width - left) / cx);
    if (cx < 0) limit = Math.min(limit, left / -cx);
    if (cy > 0) limit = Math.min(limit, (bounds.height - top) / cy);
    if (cy < 0) limit = Math.min(limit, top / -cy);
  }
  return Math.max(0, limit);
}

/**
 * Moves a box so it stays inside `bounds`. (left, top) is the box's own
 * top-left corner, which is also the origin of its CSS rotation.
 * @param {{ left: number, top: number }} position
 * @param {{ width: number, height: number }} size - unrotated, CSS pixels
 * @param {number} rotation - CSS rotation, clockwise degrees
 * @param {{ width: number, height: number }} bounds
 */
export function clampBoxPosition({ left, top }, size, rotation, bounds) {
  const corners = rotatedCorners(size, rotation);
  const xs = corners.map(([px]) => px);
  const ys = corners.map(([, py]) => py);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];

  let x = left;
  let y = top;
  if (x + maxX > bounds.width) x = bounds.width - maxX;
  if (x + minX < 0) x = 0 - minX; // not -minX, which gives -0
  if (y + maxY > bounds.height) y = bounds.height - maxY;
  if (y + minY < 0) y = 0 - minY;
  return { left: x, top: y };
}
