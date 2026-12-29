import { createPagesFromSource, nextId } from './model.js';
import { loadPdfFile } from './pdf/loader.js';
import { UserFacingError } from './pdf/validate.js';
import { createStore } from './store.js';
import { createThumbnails } from './ui/thumbnails.js';
import { showToast } from './ui/toast.js';
import { createViewer } from './ui/viewer.js';

const $ = (id) => document.getElementById(id);

const store = createStore({
  /** @type {Map<string, { id: string, name: string, pdfjsDoc: any, pdflibDoc: any }>} */
  sources: new Map(),
  pages: [],
  currentPageId: null,
  zoom: { mode: 'fit', value: 1 },
});

function getPdfPage(page) {
  const source = store.get().sources.get(page.sourceId);
  return source.pdfjsDoc.getPage(page.sourceIndex + 1);
}

// ---------- Opening files ----------

const openInput = $('input-open');

let openQueue = Promise.resolve();

/** Loads PDF files and replaces the current document with them. */
function openFiles(fileList) {
  const files = [...fileList];
  if (files.length === 0) return openQueue;
  openQueue = openQueue.then(() => loadAndShow(files));
  return openQueue;
}

async function loadAndShow(files) {
  const label = files.length === 1 ? `“${files[0].name}”` : `${files.length} files`;
  const progress = showToast(`Opening ${label}…`, { timeout: 0 });
  const loaded = [];
  try {
    for (const file of files) {
      try {
        loaded.push(await loadPdfFile(file, nextId('s')));
      } catch (error) {
        console.error(error);
        const message = error instanceof UserFacingError ? error.message : `Couldn't open “${file.name}”.`;
        showToast(message, { type: 'error' });
      }
    }
  } finally {
    progress.remove();
  }
  if (loaded.length === 0) return;

  const old = store.get().sources;
  const pages = loaded.flatMap((source) => createPagesFromSource(source));
  store.set({
    sources: new Map(loaded.map((source) => [source.id, source])),
    pages,
    currentPageId: pages[0].id,
  });
  for (const source of old.values()) source.pdfjsDoc.destroy();
}

$('btn-open').addEventListener('click', () => openInput.click());
$('btn-open-empty').addEventListener('click', () => openInput.click());
openInput.addEventListener('change', () => {
  openFiles(openInput.files);
  openInput.value = ''; // allow choosing the same file again
});

// Drop files anywhere on the page.
const dropOverlay = $('drop-overlay');
let dragDepth = 0;
const carriesFiles = (event) => event.dataTransfer?.types.includes('Files');

window.addEventListener('dragenter', (event) => {
  if (!carriesFiles(event)) return;
  dragDepth += 1;
  dropOverlay.hidden = false;
});
window.addEventListener('dragleave', (event) => {
  if (!carriesFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.hidden = true;
});
window.addEventListener('dragover', (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('drop', (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  openFiles(event.dataTransfer.files);
});

// ---------- Views ----------

createThumbnails({
  store,
  list: $('thumbnails'),
  scrollRoot: $('sidebar'),
  getPdfPage,
});

const viewer = createViewer({
  store,
  scroll: $('viewer-scroll'),
  stage: $('page-stage'),
  getPdfPage,
  controls: {
    prev: $('btn-prev'),
    next: $('btn-next'),
    pageLabel: $('page-label'),
    zoomOut: $('btn-zoom-out'),
    zoomIn: $('btn-zoom-in'),
    zoomLabel: $('zoom-label'),
    fit: $('btn-fit'),
  },
});

function updateChrome(state) {
  const hasPages = state.pages.length > 0;
  $('empty-state').hidden = hasPages;
  $('page-stage').hidden = !hasPages;
  $('viewer-bar').hidden = !hasPages;
  $('workspace').classList.toggle('is-empty', !hasPages);
  const first = state.sources.values().next().value;
  document.title = first ? `${first.name} – PDF Editor` : 'PDF Editor';
}
store.subscribe(updateChrome);
updateChrome(store.get());

// ---------- Keyboard ----------

const isTyping = (target) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

window.addEventListener('keydown', (event) => {
  if (isTyping(event.target) || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'PageDown') {
    event.preventDefault();
    viewer.goTo(1);
  } else if (event.key === 'PageUp') {
    event.preventDefault();
    viewer.goTo(-1);
  }
});
