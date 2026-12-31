import { displaySize } from '../model.js';
import { contentKey } from '../pdf/page-edits.js';

/** CSS pixels per PDF point: 100% zoom shows the page at its physical size. */
export const CSS_UNITS = 96 / 72;
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const MAX_FIT_ZOOM = 1.5;
const STAGE_MARGIN = 48; // horizontal padding of .viewer-scroll, both sides
// iOS Safari refuses canvases above ~16.7 megapixels. Above that, render at
// a lower pixel ratio instead of failing.
const MAX_CANVAS_PIXELS = 16_777_216;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function currentPage(state) {
  return state.pages.find((page) => page.id === state.currentPageId) ?? null;
}

/**
 * Main page view. Renders the current page at the current zoom and keeps the
 * page navigation and zoom controls in sync.
 */
export function createViewer({ store, scroll, stage, controls, getPdfPage }) {
  let canvas = null;
  let renderTask = null;
  let token = 0;
  let frame = 0;
  /** Viewport of the page as currently laid out (CSS pixels). */
  let viewport = null;
  /** Page id and rotation that `viewport` belongs to. */
  let laidOut = null;
  const viewportListeners = new Set();
  const renderedListeners = new Set();

  function fitZoom(page) {
    const available = Math.max(100, scroll.clientWidth - STAGE_MARGIN);
    return clamp(available / (displaySize(page).width * CSS_UNITS), ZOOM_STEPS[0], MAX_FIT_ZOOM);
  }

  function effectiveZoom(state, page = currentPage(state)) {
    if (!page) return 1;
    return state.zoom.mode === 'fit' ? fitZoom(page) : state.zoom.value;
  }

  function scheduleRender() {
    cancelAnimationFrame(frame);
    stage.setAttribute('aria-busy', 'true');
    frame = requestAnimationFrame(async () => {
      const myToken = ++token;
      try {
        await render(myToken);
      } catch (error) {
        // Failures of a render that has been superseded don't matter.
        if (myToken !== token) return;
        console.error('Page rendering failed', error);
        stage.setAttribute('aria-busy', 'false');
        stage.classList.remove('is-blank');
      }
    });
  }

  async function render(myToken) {
    renderTask?.cancel();
    renderTask = null;

    const state = store.get();
    const page = currentPage(state);
    if (!page) {
      canvas?.remove();
      canvas = null;
      stage.classList.remove('is-blank');
      viewport = null;
      laidOut = null;
      stage.setAttribute('aria-busy', 'false');
      return;
    }
    stage.setAttribute('aria-busy', 'true');

    const pdfPage = await getPdfPage(page);
    if (myToken !== token) return;

    const zoom = effectiveZoom(state, page);
    const next = pdfPage.getViewport({ scale: zoom * CSS_UNITS, rotation: page.rotation });
    // Keep the old canvas, stretched, while zooming. Drop it when the page or
    // its rotation changed, so a wrong page is never shown.
    if (laidOut?.pageId !== page.id || laidOut?.rotation !== page.rotation) {
      canvas?.remove();
      canvas = null;
      stage.classList.add('is-blank');
    }
    laidOut = { pageId: page.id, rotation: page.rotation };
    viewport = next;
    stage.style.width = `${next.width}px`;
    stage.style.height = `${next.height}px`;
    for (const listener of viewportListeners) listener(viewport, page, pdfPage);

    const ratio = Math.min(
      window.devicePixelRatio || 1,
      Math.sqrt(MAX_CANVAS_PIXELS / (next.width * next.height)),
    );
    const fresh = document.createElement('canvas');
    fresh.className = 'page-canvas';
    fresh.width = Math.max(1, Math.floor(next.width * ratio));
    fresh.height = Math.max(1, Math.floor(next.height * ratio));

    const task = pdfPage.render({
      canvas: fresh,
      viewport: next,
      transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
    });
    renderTask = task;
    try {
      await task.promise;
    } catch (error) {
      if (error?.name === 'RenderingCancelledException') return;
      throw error;
    }
    if (myToken !== token) return;
    renderTask = null;

    if (canvas) {
      canvas.replaceWith(fresh);
    } else {
      // A page that wasn't showing: it fades in.
      fresh.classList.add('is-entering');
      stage.prepend(fresh);
      stage.classList.remove('is-blank');
    }
    canvas = fresh;
    stage.setAttribute('aria-busy', 'false');
    for (const listener of renderedListeners) listener(page);
  }

  // ---------- Controls ----------

  const { prev, next, pageLabel, zoomOut, zoomIn, zoomLabel, fit } = controls;

  function goTo(offset) {
    const { pages, currentPageId } = store.get();
    const index = pages.findIndex((p) => p.id === currentPageId);
    const target = pages[index + offset];
    if (target) store.set({ currentPageId: target.id });
  }

  function stepZoom(direction) {
    const state = store.get();
    const zoom = effectiveZoom(state);
    const candidates = direction > 0
      ? ZOOM_STEPS.filter((z) => z > zoom + 0.001)
      : ZOOM_STEPS.filter((z) => z < zoom - 0.001);
    const value = direction > 0 ? candidates[0] : candidates.at(-1);
    if (value) store.set({ zoom: { mode: 'custom', value } });
  }

  prev.addEventListener('click', () => goTo(-1));
  next.addEventListener('click', () => goTo(1));
  zoomOut.addEventListener('click', () => stepZoom(-1));
  zoomIn.addEventListener('click', () => stepZoom(1));
  fit.addEventListener('click', () => store.set({ zoom: { mode: 'fit', value: 1 } }));

  function updateControls(state) {
    const index = state.pages.findIndex((p) => p.id === state.currentPageId);
    const count = state.pages.length;
    pageLabel.textContent = count ? `Page ${index + 1} of ${count}` : '';
    prev.disabled = index <= 0;
    next.disabled = index < 0 || index >= count - 1;

    const zoom = effectiveZoom(state);
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    zoomOut.disabled = zoom <= ZOOM_STEPS[0] + 0.001;
    zoomIn.disabled = zoom >= ZOOM_STEPS.at(-1) - 0.001;
    fit.setAttribute('aria-pressed', String(state.zoom.mode === 'fit'));
  }

  // ---------- Wiring ----------

  store.subscribe((state, prevState) => {
    const page = currentPage(state);
    const before = currentPage(prevState);
    if (
      page?.id !== before?.id ||
      page?.rotation !== before?.rotation ||
      state.zoom !== prevState.zoom ||
      // Edits to existing text change what the canvas shows.
      (page && before && contentKey(page) !== contentKey(before))
    ) {
      if (page?.id !== before?.id) scroll.scrollTo({ top: 0, left: 0 });
      scheduleRender();
    }
    updateControls(state);
  });

  // Re-fit when the available width changes (window resize, sidebar).
  let lastWidth = scroll.clientWidth;
  new ResizeObserver(() => {
    if (scroll.clientWidth === lastWidth) return;
    lastWidth = scroll.clientWidth;
    const state = store.get();
    if (state.zoom.mode === 'fit' && currentPage(state)) {
      scheduleRender();
      updateControls(state);
    }
  }).observe(scroll);

  updateControls(store.get());

  return {
    goTo,
    /** The current page's viewport (CSS pixels), or null if none. */
    getViewport: () => viewport,
    /** Called with (viewport, page, pdfPage) each time the page is laid out. */
    onViewportChange(listener) {
      viewportListeners.add(listener);
      return () => viewportListeners.delete(listener);
    },
    /** Called with the page each time a newly drawn canvas of it is shown. */
    onRendered(listener) {
      renderedListeners.add(listener);
      return () => renderedListeners.delete(listener);
    },
    /** The page's canvas, for reading what it shows. */
    getCanvas: () => canvas,
  };
}
