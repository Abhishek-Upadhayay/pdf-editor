// First, so the Trusted Types policy exists before anything starts a worker.
import './trusted-types.js';
import {
  createPagesFromSource,
  deletePage,
  findAnnotation,
  movePage,
  nextId,
  pageAfterDeletion,
  rotatePage,
  updateAnnotation,
} from './model.js';
import { imageDrawsOf, inspectTextRegion } from './pdf/edit-text.js';
import { boxToPixels, estimateColors, imageAt, regionToImageBox, rgbToHex } from './pdf/image-text.js';
import { buildPdf, outputFileName } from './pdf/export.js';
import { loadPdfFile } from './pdf/loader.js';
import { createPreviewCache } from './pdf/preview.js';
import { UserFacingError } from './pdf/validate.js';
import { createStore } from './store.js';
import { DEFAULT_FONT, MAX_FONT_SIZE, MIN_FONT_SIZE, describeFont, fontName } from './text.js';
import { hasDevanagari } from './hinglish/devanagari.js';
import { layoutAnnotationText, normalizeText } from './text/layout.js';
import { matchExistingText } from './text/match.js';
import { createAnnotationLayer } from './ui/annotations.js';
import { downloadBytes } from './ui/download.js';
import { loadFonts, textFonts } from './ui/fonts.js';
import { createExistingTextLayer } from './ui/existing-text.js';
import { createHinglishInput } from './ui/hinglish-input.js';
import { createImageCleaner } from './ui/image-pixels.js';
import { loadImageFile } from './ui/images.js';
import { createInspectorUpdater } from './ui/inspector-state.js';
import { flash, leave } from './ui/motion.js';
import { hasTextImages } from './ui/ocr.js';
import { createOcrPanel } from './ui/ocr-panel.js';
import { measureTextMetrics } from './ui/text-metrics.js';
import { createThemeSwitch } from './ui/theme.js';
import { createThumbnails } from './ui/thumbnails.js';
import { showToast } from './ui/toast.js';
import { createViewer, currentPage } from './ui/viewer.js';

const $ = (id) => document.getElementById(id);

createThemeSwitch($('btn-theme'));

const store = createStore({
  /** @type {Map<string, { id: string, name: string, pdfjsDoc: any, pdflibDoc: any }>} */
  sources: new Map(),
  pages: [],
  currentPageId: null,
  zoom: { mode: 'fit', value: 1 },
  /** True when there are edits that haven't been downloaded. */
  dirty: false,
  exporting: false,
  /** Annotation selected on the current page, or null. */
  selectedAnnotationId: null,
  /** Font, size and color for the next text box; follows the last change. */
  textDefaults: { fontSize: 14, color: '#000000', font: DEFAULT_FONT },
  /** "Edit text" mode: text already in the PDF can be clicked and changed. */
  editingText: false,
  /** @type {Map<string, { id: string, bytes: Uint8Array, url: string, width: number, height: number }>} */
  images: new Map(),
});

// The fonts text is shown and saved in, and where each puts its baseline:
// measured once they're registered, used when exporting text.
const fontCatalog = loadFonts();
const textMetrics = fontCatalog.then(() => measureTextMetrics());
let measuredMetrics = null;
textMetrics.then((metrics) => {
  measuredMetrics = metrics;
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

// Edited copies of images whose text was changed, for the preview and the download.
const imageCleaner = createImageCleaner();

// Pages with edited text are shown from copies with the original removed.
const previews = createPreviewCache({ getSource: (id) => store.get().sources.get(id), cleanImage: imageCleaner.cleanImage });
const getPdfPage = (page) => previews.getPage(page);
store.subscribe((state, prev) => {
  if (state.pages !== prev.pages) previews.prune(new Set(state.pages.map((page) => page.id)));
});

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
  const progress = showToast(`${mode === 'append' ? 'Adding' : 'Opening'} ${label}…`, { timeout: 0, busy: true });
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
    leave(progress);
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
    showToast(`Added ${count} at the end.`, { type: 'success' });
    return;
  }

  store.set({
    sources: new Map(loaded.map((source) => [source.id, source])),
    pages: added,
    currentPageId: added[0].id,
    selectedAnnotationId: null,
    images: new Map(),
    dirty: false,
  });
  for (const source of state.sources.values()) source.pdfjsDoc.loadingTask.destroy();
  for (const image of state.images.values()) URL.revokeObjectURL(image.url);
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
  // Finish typing first, and drop text that was opened but not changed.
  annotationLayer.settle();
  const { pages, sources, images, exporting } = store.get();
  if (exporting || pages.length === 0) return;
  store.set({ exporting: true });
  try {
    const { bytes, replacedCharacters } = await buildPdf({
      pages,
      sources,
      images,
      textMetrics: await textMetrics,
      cleanImage: imageCleaner.cleanImage,
      fonts: await textFonts(),
    });
    downloadBytes(bytes, outputFileName(pages, sources));
    // The button's icon turns into a check for a moment.
    flash(downloadButton, 'is-done', 1800);
    if (replacedCharacters > 0) {
      const count = replacedCharacters === 1 ? '1 character' : `${replacedCharacters} characters`;
      showToast(`Downloaded. ${count} that no available font has ${replacedCharacters === 1 ? 'was' : 'were'} saved as “?”.`, { type: 'warning', timeout: 8000 });
    }
    // Edits made while the file was being built are still unsaved.
    store.set((state) => ({ dirty: state.pages === pages ? false : state.dirty }));
  } catch (error) {
    console.error('Export failed', error?.stack ?? error);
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
  showToast(`Deleted page ${index + 1}.`, { type: 'success' });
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

// ---------- Annotations ----------

const selectionGroup = $('group-selection');
const textControls = $('text-controls');
const fontFamilyInput = $('input-font-family');
const boldButton = $('btn-bold');
const italicButton = $('btn-italic');
const restoreButton = $('btn-restore-text');
const hinglishButton = $('btn-hinglish');
const fontSizeInput = $('input-font-size');
const colorInput = $('input-text-color');
const textWarning = $('text-warning');
let catalog = null;
fontCatalog.then((loaded) => {
  catalog = loaded;
  updateSelectionControls(store.get());
});

/** Characters of a text annotation that no font in its style has. */
function unsupportedCharacters(annotation) {
  if (!catalog) return 0;
  let count = 0;
  for (const ch of normalizeText(annotation.text)) {
    if (ch !== '\n' && !catalog.covers(annotation.font, ch.codePointAt(0))) count += 1;
  }
  return count;
}

function selectedAnnotation(state) {
  if (!state.selectedAnnotationId) return null;
  return findAnnotation(state.pages, state.selectedAnnotationId)?.annotation ?? null;
}

function updateSelected(patch) {
  const id = store.get().selectedAnnotationId;
  if (id) editPages((pages) => updateAnnotation(pages, id, patch));
}

/** Sizes from existing text can have many decimals; show one. */
const shownSize = (size) => String(Math.round(size * 10) / 10);

function updateSelectionControls(state) {
  const annotation = selectedAnnotation(state);
  selectionGroup.hidden = !annotation;
  const isText = annotation?.type === 'text';
  const isReplacement = Boolean(annotation?.replaces);
  $('selection-label').textContent = isReplacement ? 'Edited text' : isText ? 'Text' : 'Signature';
  textControls.hidden = !isText;
  restoreButton.hidden = !isReplacement;
  textWarning.hidden = !isText || unsupportedCharacters(annotation) === 0;
  if (!isText) return;
  const font = describeFont(annotation.font);
  fontFamilyInput.value = font.family;
  boldButton.setAttribute('aria-pressed', String(font.bold));
  italicButton.setAttribute('aria-pressed', String(font.italic));
  // Don't overwrite what the user is typing in the size field.
  if (document.activeElement !== fontSizeInput) fontSizeInput.value = shownSize(annotation.fontSize);
  if (colorInput.value !== annotation.color) colorInput.value = annotation.color;
  updateHinglishButton(annotation);
}

// ---------- Hinglish typing ----------

const hinglish = createHinglishInput({
  load: () => import('./hinglish/index.js').then((module) => module.loadTransliterator()),
  onChange: () => updateHinglishButton(selectedAnnotation(store.get())),
});

/** On while text is typed in Hinglish: for the text being edited, or the selected text's kind. */
function updateHinglishButton(annotation) {
  if (annotation?.type !== 'text') return;
  const on = hinglish.enabled ?? hinglish.isEnabledFor(annotation.text);
  hinglishButton.setAttribute('aria-pressed', String(on));
}

// Pressing the switch keeps the text box being typed in focused.
hinglishButton.addEventListener('pointerdown', (event) => event.preventDefault());
hinglishButton.addEventListener('click', () => {
  const annotation = selectedAnnotation(store.get());
  if (annotation?.type !== 'text') return;
  const on = hinglishButton.getAttribute('aria-pressed') === 'true';
  if (hinglish.enabled !== null) hinglish.setEnabled(!on);
  else hinglish.setEnabled(!on, hasDevanagari(annotation.text) ? 'hindi' : 'other');
  updateHinglishButton(annotation);
});

/** Changes the selected text's font, and the font of the next text box. */
function changeFont(change) {
  const annotation = selectedAnnotation(store.get());
  if (annotation?.type !== 'text') return;
  const current = describeFont(annotation.font);
  const next = fontName(change.family ?? current.family, {
    bold: change.bold ?? current.bold,
    italic: change.italic ?? current.italic,
  });
  // The width and spacing that matched the original were for the matched family.
  const familyChanged = change.family !== undefined && change.family !== current.family;
  updateSelected(familyChanged ? { font: next, scaleX: 1, wordSpacing: 0 } : { font: next });
  store.set((state) => ({ textDefaults: { ...state.textDefaults, font: next } }));
}

fontFamilyInput.addEventListener('change', () => changeFont({ family: fontFamilyInput.value }));
boldButton.addEventListener('click', () => changeFont({ bold: boldButton.getAttribute('aria-pressed') !== 'true' }));
italicButton.addEventListener('click', () => changeFont({ italic: italicButton.getAttribute('aria-pressed') !== 'true' }));
restoreButton.addEventListener('click', () => {
  annotationLayer.restoreSelected();
  showToast('Original text restored.', { type: 'success' });
});

fontSizeInput.addEventListener('input', () => {
  const size = Number(fontSizeInput.value);
  if (!Number.isFinite(size) || size < MIN_FONT_SIZE || size > MAX_FONT_SIZE) return;
  updateSelected({ fontSize: size });
  store.set((state) => ({ textDefaults: { ...state.textDefaults, fontSize: size } }));
});
fontSizeInput.addEventListener('change', () => {
  // Show the size actually in use if the typed value was out of range.
  const annotation = selectedAnnotation(store.get());
  if (annotation?.type === 'text') fontSizeInput.value = shownSize(annotation.fontSize);
});
colorInput.addEventListener('input', () => {
  updateSelected({ color: colorInput.value });
  store.set((state) => ({ textDefaults: { ...state.textDefaults, color: colorInput.value } }));
});

store.subscribe((state, prev) => {
  // Drop a selection that is no longer on the current page.
  if (state.selectedAnnotationId) {
    const onPage = currentPage(state)?.annotations.some((a) => a.id === state.selectedAnnotationId);
    if (!onPage) {
      store.set({ selectedAnnotationId: null });
      return;
    }
  }
  if (state.pages !== prev.pages || state.selectedAnnotationId !== prev.selectedAnnotationId) {
    updateSelectionControls(state);
  }
});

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

// ---------- Text in images ----------

const sameBox = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

const ocrPanel = createOcrPanel({
  store,
  cleaner: imageCleaner,
  currentPage,
  getSource: (page) => store.get().sources.get(page.sourceId),
  onFound: () => existingText.refresh(),
});

/** Lines found in the current page's images that haven't been edited yet. */
function currentImageLines() {
  const page = currentPage(store.get());
  if (!page) return [];
  const edited = page.annotations.map((a) => a.replaces?.image).filter(Boolean);
  return ocrPanel.linesFor(page).filter(
    (line) => !edited.some((e) => e.path.join('/') === line.path.join('/') && sameBox(e.box, line.box)),
  );
}

/** The picture of a scanned page's text, under its invisible text layer. */
async function findImageUnder(page, region) {
  const source = store.get().sources.get(page.sourceId);
  const draws = imageDrawsOf(source.pdflibDoc.getPage(page.sourceIndex));
  const { origin, direction, up, length, size } = region;
  const middle = [origin[0] + direction[0] * length / 2 + up[0] * 0.3 * size, origin[1] + direction[1] * length / 2 + up[1] * 0.3 * size];
  const draw = imageAt(draws, middle);
  if (!draw) return null;
  const box = regionToImageBox(draw, region);
  const core = regionToImageBox(draw, region, { padding: 0 });
  const pixels = await imageCleaner.pixels(source, page.sourceIndex, draw);
  const { ink } = estimateColors(pixels.data, pixels.width, pixels.height, boxToPixels(box, pixels.width, pixels.height));
  return { path: draw.path, box, core, color: rgbToHex(ink) };
}

const autoReadPages = new Set();

// Created before the annotation layer, so its outlines sit underneath.
const existingText = createExistingTextLayer({
  stage: $('page-stage'),
  viewer,
  onPick: (item) => annotationLayer.editExisting(item),
  getImageLines: currentImageLines,
  onPickImageLine: (line) => annotationLayer.editImageText(line),
  onDrawn: ({ textItems, imageLines }) => {
    const page = currentPage(store.get());
    const source = page && store.get().sources.get(page.sourceId);
    if (!source || textItems || imageLines || autoReadPages.has(page.id) || ocrPanel.wasRead(page) || ocrPanel.isRunning()) return;
    if (!hasTextImages(source, page.sourceIndex)) return;
    // A scanned page: its text is part of an image. Read it right away, so
    // it can be clicked and changed like any other text.
    autoReadPages.add(page.id);
    ocrPanel.read();
  },
});

const annotationLayer = createAnnotationLayer({
  store,
  stage: $('page-stage'),
  scroll: $('viewer-scroll'),
  viewer,
  editPages,
  getTextDefaults: () => store.get().textDefaults,
  getTextMetrics: () => measuredMetrics,
  notify: (message) => showToast(message),
  findImageUnder,
  typing: hinglish,
  justify: async (annotation) => (await layoutAnnotationText(annotation, await textFonts())).wordSpacing,
  matchExisting: async (original) => matchExistingText(original, await textFonts()),
  // Existing text is looked up in the original file, the same content the
  // download starts from.
  inspectExistingText: (page, region) => {
    const source = store.get().sources.get(page.sourceId);
    return inspectTextRegion(source.pdflibDoc.getPage(page.sourceIndex), region);
  },
});

const editTextButton = $('btn-edit-text');
let editTextTipShown = false;
editTextButton.addEventListener('click', () => store.set((state) => ({ editingText: !state.editingText })));
store.subscribe((state, prev) => {
  if (state.editingText !== prev.editingText || currentPage(state) !== currentPage(prev) || state.sources !== prev.sources) {
    ocrPanel.update(state);
  }
  if (state.editingText === prev.editingText) return;
  existingText.setEnabled(state.editingText);
  annotationLayer.setEditTextMode(state.editingText);
  editTextButton.setAttribute('aria-pressed', String(state.editingText));
  if (state.editingText && !editTextTipShown) {
    editTextTipShown = true;
    showToast('Click any text on the page to change it. Press Escape or click Edit text again when you\'re done.');
  }
});

$('btn-add-text').addEventListener('click', () => annotationLayer.addText());

const signatureInput = $('input-signature');
$('btn-add-signature').addEventListener('click', () => signatureInput.click());
signatureInput.addEventListener('change', async () => {
  const [file] = signatureInput.files;
  signatureInput.value = '';
  if (!file) return;
  try {
    const image = await loadImageFile(file, nextId('img'));
    store.set((state) => ({ images: new Map(state.images).set(image.id, image) }));
    annotationLayer.addImage(image);
  } catch (error) {
    console.error(error);
    showToast(error instanceof UserFacingError ? error.message : `Couldn't add “${file.name}”.`, { type: 'error' });
  }
});
$('btn-delete-annotation').addEventListener('click', () => annotationLayer.removeSelected());

function updateChrome(state) {
  const hasPages = state.pages.length > 0;
  $('btn-add-text').disabled = !hasPages;
  editTextButton.disabled = !hasPages;
  $('btn-add-signature').disabled = !hasPages;
  $('empty-state').hidden = hasPages;
  $('page-stage').hidden = !hasPages;
  $('viewer-bar').hidden = !hasPages;
  $('workspace').classList.toggle('is-empty', !hasPages);
  $('btn-add-pdf').disabled = !hasPages;
  downloadButton.disabled = !hasPages || state.exporting;
  downloadButton.setAttribute('aria-busy', String(state.exporting));
  updatePageButtons(state);
  updateInspector(state);
  // Same file the download will be named after: the first page's.
  const first = state.sources.get(state.pages[0]?.sourceId);
  document.title = first ? `${first.name} – PDF Editor` : 'PDF Editor';
}
const updateInspector = createInspectorUpdater({ currentPage, selectedAnnotation });
store.subscribe(updateChrome);
updateChrome(store.get());
ocrPanel.update(store.get());

// ---------- Keyboard ----------

const isTyping = (target) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

window.addEventListener('keydown', (event) => {
  if (isTyping(event.target) || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'Escape' && store.get().editingText && !event.target.closest?.('.annotation')) {
    store.set({ editingText: false });
    return;
  }
  if (event.key === 'PageDown') {
    event.preventDefault();
    viewer.goTo(1);
  } else if (event.key === 'PageUp') {
    event.preventDefault();
    viewer.goTo(-1);
  }
});
