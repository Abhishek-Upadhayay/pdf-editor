import { displaySize, dropIndexToTarget } from '../model.js';
import { contentKey } from '../pdf/page-edits.js';
import { renderStaticAnnotations } from './annotations.js';
import { settle } from './motion.js';

const FALLBACK_WIDTH = 160;
const DRAG_TYPE = 'application/x-pdf-editor-page';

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
      await job();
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

/** What decides a thumbnail's shape: the page and its rotation. */
const geometryKey = (page) => `${page.sourceId}:${page.sourceIndex}:${page.rotation}`;
/** Everything that changes how a thumbnail's canvas looks. */
const renderKey = (page) => `${geometryKey(page)}:${contentKey(page)}`;

/**
 * Sidebar of page thumbnails: an ARIA listbox whose selected option is the
 * current page. Items are keyed by page id and reconciled on every state
 * change. Canvases are rendered lazily, only for items near the visible
 * area, and converted to images so the browser can drop their pixels when
 * they scroll away. Items can be dragged to reorder pages.
 *
 * @param {object} options
 * @param {(pageId: string, toIndex: number) => void} options.onMove
 */
export function createThumbnails({ store, list, scrollRoot, getPdfPage, onMove }) {
  /** @type {Map<string, { page: any, li: HTMLLIElement, frame: HTMLElement, img: HTMLImageElement, overlay: HTMLElement, label: HTMLElement, visible: boolean, renderedKey: string | null, renderedGeometry: string | null, url: string | null, baseViewport: any, drawnAnnotations: any }>} */
  const items = new Map();
  const queue = createSerialQueue();

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const item = items.get(entry.target.dataset.pageId);
        if (!item) continue;
        item.visible = entry.isIntersecting;
        // Pages in view that aren't drawn yet shimmer until they are.
        item.frame.classList.toggle('is-loading', item.visible && !item.img.hasAttribute('src'));
        if (item.visible) schedule(item);
      }
    },
    { root: scrollRoot, rootMargin: '400px 0px' },
  );

  function createItem(page, stagger = 0) {
    const li = document.createElement('li');
    // A new page slides in (once: moving it later doesn't replay that).
    li.className = 'thumb-item is-new';
    li.style.setProperty('--stagger', String(stagger));
    settle(li, 'is-new');
    li.dataset.pageId = page.id;
    li.setAttribute('role', 'option');
    li.draggable = true;

    const frame = document.createElement('span');
    frame.className = 'thumb-frame';

    const img = document.createElement('img');
    img.className = 'thumb-image';
    img.alt = '';
    img.draggable = false;
    // The drawn page fades in over the loading shimmer.
    img.addEventListener('load', () => {
      frame.classList.remove('is-loading');
      img.classList.add('is-loaded');
    });
    // Annotations are drawn over the image, at the page's natural size, and
    // the whole overlay is scaled down to the thumbnail.
    const overlay = document.createElement('span');
    overlay.className = 'thumb-overlay';
    frame.append(img, overlay);

    const label = document.createElement('span');
    label.className = 'thumb-label';
    label.setAttribute('aria-hidden', 'true');

    li.append(frame, label);
    return {
      page, li, frame, img, overlay, label,
      visible: false, renderedKey: null, renderedGeometry: null, url: null, baseViewport: null, drawnAnnotations: null,
    };
  }

  function schedule(item) {
    if (!item.visible || item.renderedKey === renderKey(item.page)) return;
    const key = renderKey(item.page);
    queue.add(item.page.id, () =>
      render(item).catch((error) => {
        // A page that was removed or edited mid-render fails harmlessly.
        if (items.get(item.page.id) === item && renderKey(item.page) === key) {
          console.error('Thumbnail rendering failed', error);
        }
      }),
    );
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
    item.renderedGeometry = geometryKey(page);
    item.baseViewport = unscaled;
    item.drawnAnnotations = null;
    drawOverlay(item);
  }

  /** Redraws the annotation overlay if the annotations or the size changed. */
  function drawOverlay(item, force = false) {
    const { page, baseViewport, overlay } = item;
    if (!baseViewport || item.renderedGeometry !== geometryKey(page)) {
      overlay.replaceChildren();
      item.drawnAnnotations = null;
      return;
    }
    overlay.style.width = `${baseViewport.width}px`;
    overlay.style.height = `${baseViewport.height}px`;
    overlay.style.transform = `scale(${item.frame.clientWidth / baseViewport.width})`;
    if (!force && item.drawnAnnotations === page.annotations) return;
    renderStaticAnnotations(overlay, page, baseViewport, store.get().images);
    item.drawnAnnotations = page.annotations;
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
    const currentBefore = prev?.pages.findIndex((p) => p.id === prev.currentPageId);
    const currentNow = state.pages.findIndex((p) => p.id === state.currentPageId);
    let added = 0;

    state.pages.forEach((page, index) => {
      seen.add(page.id);
      let item = items.get(page.id);
      if (!item) {
        item = createItem(page, Math.min(added++, 8));
        items.set(page.id, item);
        observer.observe(item.li);
      }
      item.page = page;

      const { width, height } = displaySize(page);
      item.frame.style.aspectRatio = `${width} / ${height}`;
      // After a rotation the old image would show stretched until the new
      // one is ready, so it goes. After a text edit the old image stays
      // until the new one replaces it.
      if (item.renderedGeometry && item.renderedGeometry !== geometryKey(page)) {
        item.img.removeAttribute('src');
        item.frame.classList.toggle('is-loading', item.visible);
        item.renderedKey = null;
        item.renderedGeometry = null;
      }
      drawOverlay(item);
      item.label.textContent = String(index + 1);
      item.li.setAttribute('aria-label', `Page ${index + 1}`);
      const isCurrent = index === currentNow;
      item.li.classList.toggle('is-current', isCurrent);
      item.li.setAttribute('aria-selected', String(isCurrent));
      // Roving focus: only the current page is in the tab order.
      item.li.tabIndex = isCurrent ? 0 : -1;

      // Keep DOM order equal to model order. Items that are about to be
      // removed drift to the end and are dropped below.
      const atIndex = list.children[index];
      if (atIndex !== item.li) list.insertBefore(item.li, atIndex ?? null);

      schedule(item);
    });

    for (const [id, item] of items) {
      if (!seen.has(id)) removeItem(id, item);
    }

    if (state.currentPageId !== prev?.currentPageId || currentNow !== currentBefore) {
      items.get(state.currentPageId)?.li.scrollIntoView({ block: 'nearest' });
    }
  }

  // ---------- Selection ----------

  list.addEventListener('click', (event) => {
    const li = event.target.closest('.thumb-item');
    if (li) store.set({ currentPageId: li.dataset.pageId });
  });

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
    event.preventDefault();
    if (target < 0 || target >= pages.length) return;
    store.set({ currentPageId: pages[target].id });
    items.get(pages[target].id)?.li.focus();
  });

  // ---------- Drag to reorder ----------

  let draggedId = null;
  let indicator = null;

  /** Index of the item the pointer is above the middle of, or the length. */
  function insertionIndexAt(clientY) {
    const children = [...list.children];
    const index = children.findIndex((li) => {
      const rect = li.getBoundingClientRect();
      return clientY < rect.top + rect.height / 2;
    });
    return index === -1 ? children.length : index;
  }

  function showIndicator(insertBefore) {
    const from = store.get().pages.findIndex((p) => p.id === draggedId);
    const noOp = insertBefore === from || insertBefore === from + 1;
    const children = list.children;
    const next = noOp
      ? null
      : insertBefore < children.length
        ? { li: children[insertBefore], cls: 'drop-before' }
        : { li: children[children.length - 1], cls: 'drop-after' };
    if (indicator?.li === next?.li && indicator?.cls === next?.cls) return;
    clearIndicator();
    if (next) next.li.classList.add(next.cls);
    indicator = next;
  }

  function clearIndicator() {
    indicator?.li.classList.remove(indicator.cls);
    indicator = null;
  }

  function endDrag() {
    clearIndicator();
    items.get(draggedId)?.li.classList.remove('is-dragging');
    draggedId = null;
  }

  const isPageDrag = (event) => draggedId && event.dataTransfer?.types.includes(DRAG_TYPE);

  list.addEventListener('dragstart', (event) => {
    const li = event.target.closest?.('.thumb-item');
    if (!li) return;
    draggedId = li.dataset.pageId;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(DRAG_TYPE, draggedId);
    li.classList.add('is-dragging');
  });

  // The whole sidebar is the drop zone, including the space below the list.
  scrollRoot.addEventListener('dragover', (event) => {
    if (!isPageDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    showIndicator(insertionIndexAt(event.clientY));
  });

  scrollRoot.addEventListener('dragleave', (event) => {
    if (isPageDrag(event) && !scrollRoot.contains(event.relatedTarget)) clearIndicator();
  });

  scrollRoot.addEventListener('drop', (event) => {
    if (!isPageDrag(event)) return;
    event.preventDefault();
    const id = draggedId;
    const from = store.get().pages.findIndex((p) => p.id === id);
    const to = dropIndexToTarget(from, insertionIndexAt(event.clientY));
    endDrag();
    if (from !== -1) onMove(id, to);
  });

  list.addEventListener('dragend', endDrag);

  // ---------- Wiring ----------

  store.subscribe((state, prev) => {
    if (state.pages !== prev.pages || state.currentPageId !== prev.currentPageId) sync(state, prev);
    if (state.images !== prev.images) for (const item of items.values()) drawOverlay(item, true);
  });
  sync(store.get(), null);

  // The sidebar narrows on small screens; rescale the overlays with it.
  new ResizeObserver(() => {
    for (const item of items.values()) drawOverlay(item);
  }).observe(list);
}
