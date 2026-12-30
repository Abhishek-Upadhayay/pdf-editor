import { displaySize } from '../model.js';

/**
 * The parts of the interface that describe the document: the name and page
 * count in the app bar, the page count over the thumbnails, and the "Page"
 * section of the inspector.
 */

const $ = (id) => document.getElementById(id);

const PAPER = [
  ['Letter', 612, 792, 'in'],
  ['Legal', 612, 1008, 'in'],
  ['Tabloid', 792, 1224, 'in'],
  ['A3', 841.89, 1190.55, 'mm'],
  ['A4', 595.28, 841.89, 'mm'],
  ['A5', 419.53, 595.28, 'mm'],
  ['A6', 297.64, 419.53, 'mm'],
];

const metricLocale = () => !/^en-(US|LR)$|^my\b/.test(navigator.language || 'en-US');

/** "8.5 × 11 in · Letter", "210 × 297 mm · A4" */
export function describePageSize(width, height) {
  const [short, long] = width <= height ? [width, height] : [height, width];
  const paper = PAPER.find(([, w, h]) => Math.abs(w - short) < 2 && Math.abs(h - long) < 2);
  const unit = paper ? paper[3] : metricLocale() ? 'mm' : 'in';
  const format = (pt) => (unit === 'mm' ? String(Math.round((pt / 72) * 25.4)) : String(Math.round((pt / 72) * 100) / 100));
  const size = `${format(width)} × ${format(height)} ${unit}`;
  return paper ? `${size} · ${paper[0]}` : size;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "2 text boxes, 1 signature" */
export function describeEdits(annotations) {
  const edited = annotations.filter((a) => a.replaces).length;
  const text = annotations.filter((a) => a.type === 'text' && !a.replaces).length;
  const images = annotations.filter((a) => a.type === 'image').length;
  const parts = [];
  if (edited) parts.push(plural(edited, 'text change', 'text changes'));
  if (text) parts.push(plural(text, 'text box', 'text boxes'));
  if (images) parts.push(plural(images, 'signature', 'signatures'));
  return parts.join(', ') || 'None';
}

export function updateDocumentInfo(state, page) {
  const hasPages = state.pages.length > 0;
  $('document-info').hidden = !hasPages;
  $('page-count').textContent = hasPages ? String(state.pages.length) : '';
  if (!hasPages) return;

  // Named after the first page's file, like the download.
  const first = state.sources.get(state.pages[0].sourceId);
  $('document-name').textContent = first?.name ?? 'Document';
  const files = new Set(state.pages.map((p) => p.sourceId)).size;
  $('document-meta').textContent = `${plural(state.pages.length, 'page', 'pages')}${files > 1 ? ` · ${files} files` : ''}`;
  $('document-status').hidden = !state.dirty;

  if (!page) return;
  const index = state.pages.indexOf(page);
  const { width, height } = displaySize(page);
  $('page-info-number').textContent = `${index + 1} of ${state.pages.length}`;
  $('page-info-size').textContent = describePageSize(width, height);
  $('page-info-rotation').textContent = `${page.rotation}°`;
  $('page-info-edits').textContent = describeEdits(page.annotations);
}
