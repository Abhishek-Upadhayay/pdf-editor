import { displaySize } from '../model.js';

const FALLBACK_WIDTH = 160;

/**
 * Runs async jobs one at a time, so thumbnail rendering never competes with
 * itself for the main thread. Jobs are keyed; re-adding a key replaces the
 * queued job.
 */
function createSerialQueue() {
  const pending = new Map();
  let running = false;

  async function drain() {
    if (running) return;
    running = true;
    while (pending.size > 0) {
      const [key, job] = pending.entries().next().value;
      pending.delete(key);
      try {
        await job();
      } catch (error) {
        console.error('Thumbnail rendering failed', error);
      }
    }
    running = false;
  }

  return {
    add(key, job) {
      pending.set(key, job);
      drain();
    },
    delete(key) {
      pending.delete(key);
    },
  };
}

/** Everything that changes how a thumbnail's canvas looks. */
const renderKey = (page) => `${page.sourceId}:${page.sourceIndex}:${page.rotation}`;

/**
 * Sidebar of page thumbnails. Items are keyed by page id and reconciled on
 * every state change. Canvases are rendered lazily, only for items near the
 * visible area, and converted to images so the browser can drop their
 * pixels when they scroll away.
 */
export function createThumbnails({ store, list, scrollRoot, getPdfPage }) {
  /** @type {Map<string, { page: any, li: HTMLLIElement, button: HTMLButtonElement, frame: HTMLElement, img: HTMLImageElement, label: HTMLElement, visible: boolean, renderedKey: string | null, url: string | null }>} */
  const items = new Map();
  const queue = createSerialQueue();

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const item = items.get(entry.target.dataset.pageId);
        if (!item) continue;
        item.visible = entry.isIntersecting;
        if (item.visible) schedule(item);
      }
    },
    { root: scrollRoot, rootMargin: '400px 0px' },
  );

  function createItem(page) {
    const li = document.createElement('li');
    li.className = 'thumb-item';
    li.dataset.pageId = page.id;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thumb';
    button.addEventListener('click', () => store.set({ currentPageId: page.id }));

    const frame = document.createElement('span');
    frame.className = 'thumb-frame';

    const img = document.createElement('img');
    img.className = 'thumb-image';
    img.alt = '';
    img.draggable = false;
    frame.append(img);

    const label = document.createElement('span');
    label.className = 'thumb-label';

    button.append(frame, label);
    li.append(button);
    return { page, li, button, frame, img, label, visible: false, renderedKey: null, url: null };
  }

  function schedule(item) {
    if (!item.visible || item.renderedKey === renderKey(item.page)) return;
    queue.add(item.page.id, () => render(item));
  }

  async function render(item) {
    const page = item.page;
    const key = renderKey(page);
    if (item.renderedKey === key || items.get(page.id) !== item) return;

    const pdfPage = await getPdfPage(page);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const cssWidth = item.frame.clientWidth || FALLBACK_WIDTH;
    const unscaled = pdfPage.getViewport({ scale: 1, rotation: page.rotation });
    const viewport = pdfPage.getViewport({
      scale: (cssWidth * ratio) / unscaled.width,
      rotation: page.rotation,
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await pdfPage.render({ canvas, viewport }).promise;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    // Free the canvas memory right away; the image keeps the pixels.
    canvas.width = 0;
    canvas.height = 0;

    // The page may have been rotated or removed while rendering.
    if (!blob || items.get(page.id) !== item || renderKey(item.page) !== key) return;
    if (item.url) URL.revokeObjectURL(item.url);
    item.url = URL.createObjectURL(blob);
    item.img.src = item.url;
    item.renderedKey = key;
  }

  function removeItem(id, item) {
    observer.unobserve(item.li);
    queue.delete(id);
    if (item.url) URL.revokeObjectURL(item.url);
    item.li.remove();
    items.delete(id);
  }

  function sync(state, prev) {
    const seen = new Set();

    state.pages.forEach((page, index) => {
      seen.add(page.id);
      let item = items.get(page.id);
      if (!item) {
        item = createItem(page);
        items.set(page.id, item);
        observer.observe(item.li);
      }
      item.page = page;

      const { width, height } = displaySize(page);
      item.frame.style.aspectRatio = `${width} / ${height}`;
      item.label.textContent = String(index + 1);
      item.button.setAttribute('aria-label', `Page ${index + 1} of ${state.pages.length}`);
      const isCurrent = page.id === state.currentPageId;
      item.li.classList.toggle('is-current', isCurrent);
      if (isCurrent) item.button.setAttribute('aria-current', 'page');
      else item.button.removeAttribute('aria-current');

      // Keep DOM order equal to model order. Items that are about to be
      // removed drift to the end and are dropped below.
      const atIndex = list.children[index];
      if (atIndex !== item.li) list.insertBefore(item.li, atIndex ?? null);

      schedule(item);
    });

    for (const [id, item] of items) {
      if (!seen.has(id)) removeItem(id, item);
    }

    if (state.currentPageId !== prev?.currentPageId) {
      items.get(state.currentPageId)?.li.scrollIntoView({ block: 'nearest' });
    }
  }

  // Arrow keys move through pages while a thumbnail has focus.
  list.addEventListener('keydown', (event) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { pages, currentPageId } = store.get();
    const index = pages.findIndex((p) => p.id === currentPageId);
    const target = {
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      Home: 0,
      End: pages.length - 1,
    }[event.key];
    if (target < 0 || target >= pages.length) return;
    event.preventDefault();
    store.set({ currentPageId: pages[target].id });
    items.get(pages[target].id)?.button.focus();
  });

  store.subscribe((state, prev) => {
    if (state.pages !== prev.pages || state.currentPageId !== prev.currentPageId) sync(state, prev);
  });
  sync(store.get(), null);

  return {
    /** Focuses the thumbnail of the current page, e.g. after a keyboard action. */
    focusCurrent() {
      items.get(store.get().currentPageId)?.button.focus();
    },
  };
}
