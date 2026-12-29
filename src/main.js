import {
  createPagesFromSource,
  deletePage,
  movePage,
  nextId,
  pageAfterDeletion,
  rotatePage,
} from './model.js';
import { buildPdf, outputFileName } from './pdf/export.js';
import { loadPdfFile } from './pdf/loader.js';
import { UserFacingError } from './pdf/validate.js';
import { createStore } from './store.js';
import { downloadBytes } from './ui/download.js';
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
  /** True when there are edits that haven't been downloaded. */
  dirty: false,
  exporting: false,
});

/**
 * Applies an edit to the page list and marks the document as changed.
 * An update that returns the same array is a no-op.
 */
function editPages(update, extra = {}) {
  store.set((state) => {
    const pages = update(state.pages);
    if (pages === state.pages) return null;
    return { pages, dirty: true, ...extra };
  });
}

const currentIndex = (state) => state.pages.findIndex((p) => p.id === state.currentPageId);

function getPdfPage(page) {
  const source = store.get().sources.get(page.sourceId);
  return source.pdfjsDoc.getPage(page.sourceIndex + 1);
}

// ---------- Opening and adding files ----------

const openInput = $('input-open');
const addInput = $('input-add');

// File loads run one after another, so an "add" always appends to the
// document that is open when it finishes, never to a stale one.
let loadQueue = Promise.resolve();

/**
 * Loads PDF files. "replace" starts a new document from them; "append" adds
 * their pages to the end of the open document (merge).
 * @param {FileList | File[]} fileList
 * @param {'replace' | 'append'} mode
 */
function loadFiles(fileList, mode) {
  const files = [...fileList];
  if (files.length === 0) return loadQueue;
  if (
    mode === 'replace' &&
    store.get().dirty &&
    !window.confirm('Open another file? Changes you haven\'t downloaded will be lost.')
  ) {
    return loadQueue;
  }
  loadQueue = loadQueue.then(() => loadAndShow(files, mode));
  return loadQueue;
}

async function loadAndShow(files, mode) {
  const label = files.length === 1 ? `“${files[0].name}”` : `${files.length} files`;
  const progress = showToast(`${mode === 'append' ? 'Adding' : 'Opening'} ${label}…`, { timeout: 0 });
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

  const added = loaded.flatMap((source) => createPagesFromSource(source));
  const state = store.get();

  if (mode === 'append' && state.pages.length > 0) {
    const sources = new Map(state.sources);
    for (const source of loaded) sources.set(source.id, source);
    store.set({
      sources,
      pages: [...state.pages, ...added],
      currentPageId: added[0].id,
      dirty: true,
    });
    const count = added.length === 1 ? '1 page' : `${added.length} pages`;
    showToast(`Added ${count} at the end.`);
    return;
  }

  store.set({
    sources: new Map(loaded.map((source) => [source.id, source])),
    pages: added,
    currentPageId: added[0].id,
    dirty: false,
  });
  for (const source of state.sources.values()) source.pdfjsDoc.loadingTask.destroy();
}

$('btn-open').addEventListener('click', () => openInput.click());
$('btn-open-empty').addEventListener('click', () => openInput.click());
$('btn-add-pdf').addEventListener('click', () => addInput.click());
openInput.addEventListener('change', () => {
  loadFiles(openInput.files, 'replace');
  openInput.value = ''; // allow choosing the same file again
});
addInput.addEventListener('change', () => {
  loadFiles(addInput.files, 'append');
  addInput.value = '';
});

// Drop files anywhere on the page: they open, or are added to the end when
// a document is already open (dropping never discards work).
const dropOverlay = $('drop-overlay');
let dragDepth = 0;
const carriesFiles = (event) => event.dataTransfer?.types.includes('Files');
const dropMode = () => (store.get().pages.length > 0 ? 'append' : 'replace');

window.addEventListener('dragenter', (event) => {
  if (!carriesFiles(event)) return;
  dragDepth += 1;
  $('drop-overlay-message').textContent =
    dropMode() === 'append' ? 'Drop PDF files to add their pages at the end' : 'Drop PDF files to open them';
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
  loadFiles(event.dataTransfer.files, dropMode());
});

// ---------- Download ----------

async function download() {
  const { pages, sources, exporting } = store.get();
  if (exporting || pages.length === 0) return;
  store.set({ exporting: true });
  try {
    const bytes = await buildPdf({ pages, sources });
    downloadBytes(bytes, outputFileName(pages, sources));
    // Edits made while the file was being built are still unsaved.
    store.set((state) => ({ dirty: state.pages === pages ? false : state.dirty }));
  } catch (error) {
    console.error(error);
    showToast('Couldn\'t create the PDF. Your edits are still here; try again.', { type: 'error' });
  } finally {
    store.set({ exporting: false });
  }
}

const downloadButton = $('btn-download');
downloadButton.addEventListener('click', download);

window.addEventListener('beforeunload', (event) => {
  if (!store.get().dirty) return;
  event.preventDefault();
  event.returnValue = ''; // required by older browsers to show the prompt
});

// ---------- Page operations ----------

const pageButtons = {
  rotateLeft: $('btn-rotate-left'),
  rotateRight: $('btn-rotate-right'),
  moveUp: $('btn-move-up'),
  moveDown: $('btn-move-down'),
  delete: $('btn-delete-page'),
};

function rotateCurrentPage(delta) {
  const { currentPageId } = store.get();
  if (currentPageId) editPages((pages) => rotatePage(pages, currentPageId, delta));
}

pageButtons.rotateLeft.addEventListener('click', () => rotateCurrentPage(-90));
pageButtons.rotateRight.addEventListener('click', () => rotateCurrentPage(90));

function deleteCurrentPage() {
  const state = store.get();
  const index = currentIndex(state);
  if (index === -1 || state.pages.length <= 1) return;
  const id = state.currentPageId;
  editPages((pages) => deletePage(pages, id), {
    currentPageId: pageAfterDeletion(state.pages, id),
  });
  showToast(`Deleted page ${index + 1}.`);
}

pageButtons.delete.addEventListener('click', deleteCurrentPage);

function moveCurrentPage(offset) {
  const state = store.get();
  const index = currentIndex(state);
  if (index === -1) return;
  editPages((pages) => movePage(pages, state.currentPageId, index + offset));
}

pageButtons.moveUp.addEventListener('click', () => moveCurrentPage(-1));
pageButtons.moveDown.addEventListener('click', () => moveCurrentPage(1));

function updatePageButtons(state) {
  const index = currentIndex(state);
  pageButtons.rotateLeft.disabled = index === -1;
  pageButtons.rotateRight.disabled = index === -1;
  pageButtons.moveUp.disabled = index <= 0;
  pageButtons.moveDown.disabled = index === -1 || index >= state.pages.length - 1;
  const onlyPage = state.pages.length === 1;
  pageButtons.delete.disabled = index === -1 || onlyPage;
  pageButtons.delete.title = onlyPage ? 'A PDF needs at least one page' : 'Delete page';
}

// ---------- Views ----------

createThumbnails({
  store,
  list: $('thumbnails'),
  scrollRoot: $('sidebar'),
  getPdfPage,
  onMove: (pageId, toIndex) => {
    editPages((pages) => movePage(pages, pageId, toIndex), { currentPageId: pageId });
  },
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
  $('btn-add-pdf').disabled = !hasPages;
  downloadButton.disabled = !hasPages || state.exporting;
  downloadButton.setAttribute('aria-busy', String(state.exporting));
  updatePageButtons(state);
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
