import { languageByCode, languageForRegion, languageName, languagesForLocales } from '../ocr/languages.js';
import { MAX_LANGUAGES, describeLanguages, findTextInImages, hasTextImages, loadOcrManifest } from './ocr.js';
import { showToast } from './toast.js';

/**
 * The "Text in images" panel: which languages to read, the button that reads
 * the current page's images, and its progress. Also remembers what was found
 * on each page.
 */

const STORAGE_KEY = 'pdf-editor.ocr-languages';
const $ = (id) => document.getElementById(id);

function loadChoice() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(value) && value.length && value.every((code) => typeof code === 'string')) return value;
  } catch {
    // nothing stored, or storage is blocked
  }
  return 'auto';
}

function saveChoice(choice) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // storage is blocked: the choice lasts for this visit
  }
}

const fold = (text) => text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase();
const megabytes = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

/**
 * @param {object} options
 * @param {object} options.store
 * @param {object} options.cleaner - see image-pixels.js
 * @param {(state: object) => object | null} options.currentPage
 * @param {(page: object) => object} options.getSource
 * @param {() => void} options.onFound - called when lines were found
 */
export function createOcrPanel({ store, cleaner, currentPage, getSource, onFound }) {
  const panel = $('ocr-panel');
  const runButton = $('btn-find-image-text');
  const progress = $('ocr-progress');
  const progressBar = $('ocr-progress-bar');
  const status = $('ocr-status');
  const languagesButton = $('btn-ocr-languages');
  const languagesLabel = $('ocr-languages-label');
  const dialog = $('ocr-language-dialog');
  const form = $('ocr-language-form');
  const search = $('language-search');
  const list = $('language-list');
  const chips = $('language-chips');
  const note = $('language-note');

  let choice = loadChoice();
  let running = false;
  // Languages changed while reading: read again when done.
  let readAgain = false;
  /** Lines found per source page: `${sourceId}:${index}` -> result */
  const found = new Map();
  const key = (page) => `${page.sourceId}:${page.sourceIndex}`;
  // Languages "detect automatically" tries besides the detected ones: the
  // last ones chosen, the browser's, and one common in the user's region.
  let recent = Array.isArray(choice) ? choice : [];
  const preferred = () => {
    const tags = navigator.languages?.length ? navigator.languages : [navigator.language];
    return [...new Set([...recent, ...languagesForLocales(tags), ...tags.map(languageForRegion).filter(Boolean)])];
  };

  // ---------- Panel ----------

  function updateLanguagesLabel() {
    languagesLabel.textContent = choice === 'auto' ? 'Detect automatically' : describeLanguages(choice);
  }

  function update(state = store.get()) {
    const page = currentPage(state);
    const source = page && getSource(page);
    panel.hidden = !state.editingText;
    const hasImages = Boolean(source && hasTextImages(source, page.sourceIndex));
    runButton.disabled = running || !hasImages;
    runButton.title = hasImages
      ? 'Read the text in this page\'s images, so it can be edited'
      : 'This page has no images with text';
    if (!running) {
      const result = page && found.get(key(page));
      if (!hasImages) status.textContent = 'This page has no images. Its text can be edited directly.';
      else if (result) status.textContent = describeResult(result);
      else status.textContent = '';
      status.classList.remove('is-error');
    }
  }

  function describeResult({ lines, languages, turned }) {
    if (lines.length === 0) {
      return 'No readable text was found. If the page has text, choose its language and try again.';
    }
    const count = lines.length === 1 ? '1 line' : `${lines.length} lines`;
    const sideways = turned ? ' The text on this page is sideways: rotate the page to edit it the right way up.' : '';
    return `Found ${count} in ${describeLanguages(languages)}. Click a highlighted line to change it.${sideways}`;
  }

  async function run() {
    const page = currentPage(store.get());
    if (!page || running) return;
    const source = getSource(page);
    running = true;
    update();
    progress.hidden = false;
    progressBar.style.width = '4%';
    status.textContent = 'Reading text in images…';
    try {
      const result = await findTextInImages({
        source,
        sourceIndex: page.sourceIndex,
        rotation: page.rotation,
        cleaner,
        languages: choice,
        preferred: preferred(),
        onProgress: (fraction) => {
          progressBar.style.width = `${Math.round(4 + fraction * 96)}%`;
        },
      });
      found.set(key(page), result);
      running = false;
      update();
      onFound();
      showToast(result.lines.length
        ? `Found ${result.lines.length === 1 ? '1 line' : `${result.lines.length} lines`} of text in images. Click one to change it.`
        : 'No readable text was found in this page\'s images.');
    } catch (error) {
      console.error(error);
      running = false;
      update();
      status.textContent = 'Couldn\'t read the text in the images.';
      status.classList.add('is-error');
      showToast('Couldn\'t read the text in the images.', { type: 'error' });
    } finally {
      running = false;
      progress.hidden = true;
      update();
    }
    if (readAgain) {
      readAgain = false;
      run();
    }
  }

  runButton.addEventListener('click', run);

  // ---------- Language dialog ----------

  let available = [];
  let selected = [];

  function renderChips() {
    chips.replaceChildren(
      ...selected.map((code) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip';
        chip.dataset.code = code;
        chip.setAttribute('aria-label', `Remove ${languageName(code)}`);
        chip.append(languageName(code));
        chip.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>');
        return chip;
      }),
    );
    const sizes = new Map(available.map((entry) => [entry.code, entry.size]));
    const total = selected.reduce((n, code) => n + (sizes.get(code) ?? 0), 0);
    note.textContent = form.elements['ocr-mode'].value === 'manual' && selected.length
      ? `About ${megabytes(total)} to download the first time.`
      : '';
  }

  function renderList() {
    const query = fold(search.value.trim());
    const items = available
      .map((entry) => languageByCode(entry.code) ?? { code: entry.code, name: entry.code, script: '' })
      .filter((language) => !query || fold(`${language.name} ${language.code} ${language.script}`).includes(query))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    const full = selected.length >= MAX_LANGUAGES;
    if (items.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'language-empty';
      empty.textContent = 'No language matches your search.';
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(
      ...items.map((language) => {
        const li = document.createElement('li');
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = language.code;
        box.checked = selected.includes(language.code);
        box.disabled = full && !box.checked;
        const name = document.createElement('span');
        name.textContent = language.name;
        const script = document.createElement('span');
        script.className = 'language-script';
        script.textContent = language.script;
        label.append(box, name, script);
        li.append(label);
        return li;
      }),
    );
  }

  async function openDialog() {
    const manifest = await loadOcrManifest();
    available = manifest.languages;
    const has = new Set(available.map((l) => l.code));
    selected = (Array.isArray(choice) ? choice : preferred()).filter((code) => has.has(code)).slice(0, MAX_LANGUAGES);
    if (selected.length === 0 && has.has('eng')) selected = ['eng'];
    form.elements['ocr-mode'].value = choice === 'auto' ? 'auto' : 'manual';
    search.value = '';
    search.placeholder = `Search ${available.length} languages`;
    renderList();
    renderChips();
    dialog.showModal();
  }

  languagesButton.addEventListener('click', openDialog);

  list.addEventListener('change', (event) => {
    const box = event.target;
    if (box.type !== 'checkbox') return;
    selected = box.checked
      ? [...selected, box.value].slice(0, MAX_LANGUAGES)
      : selected.filter((code) => code !== box.value);
    form.elements['ocr-mode'].value = 'manual';
    renderList();
    renderChips();
  });

  chips.addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    selected = selected.filter((code) => code !== chip.dataset.code);
    renderList();
    renderChips();
  });

  form.addEventListener('change', (event) => {
    if (event.target.name === 'ocr-mode') renderChips();
  });

  search.addEventListener('input', renderList);
  // Enter in the search box shouldn't close the dialog.
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.preventDefault();
  });

  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'apply') return;
    const manual = form.elements['ocr-mode'].value === 'manual' && selected.length > 0;
    choice = manual ? [...selected] : 'auto';
    if (manual) recent = [...selected];
    saveChoice(choice);
    updateLanguagesLabel();
    // Read the page again with the new languages.
    const state = store.get();
    const page = currentPage(state);
    const source = page && getSource(page);
    if (!source || !state.editingText || !hasTextImages(source, page.sourceIndex)) return;
    if (running) readAgain = true;
    else run();
  });

  updateLanguagesLabel();

  return {
    update,
    /** Reads the text in the current page's images. */
    read: run,
    isRunning: () => running,
    /** Lines found in the images of a page, if it was read. */
    linesFor: (page) => found.get(key(page))?.lines ?? [],
    wasRead: (page) => found.has(key(page)),
  };
}
