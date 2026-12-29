import { clampBoxPosition, maxScaleWithinBounds, screenRotation, viewportScale } from '../geometry.js';
import { addAnnotation, displaySize, nextId, removeAnnotation, updateAnnotation } from '../model.js';
import { TEXT_LINE_HEIGHT } from '../text.js';
import { currentPage } from './viewer.js';

const DRAG_THRESHOLD = 3; // CSS px a press must move before it becomes a drag
const MIN_IMAGE_SIZE = 12; // CSS px, shortest side while resizing
const DEFAULT_IMAGE_WIDTH = 180; // points (2.5 in), for a newly placed image

/** Position, size and rotation of an annotation in a viewport's CSS pixels. */
export function layoutAnnotation(annotation, page, viewport) {
  const [left, top] = viewport.convertToViewportPoint(annotation.x, annotation.y);
  const scale = viewportScale(viewport);
  const layout = { left, top, rotation: screenRotation(annotation.rotation, page.rotation) };
  if (annotation.type === 'text') layout.fontSize = annotation.fontSize * scale;
  if (annotation.type === 'image') {
    layout.width = annotation.width * scale;
    layout.height = annotation.height * scale;
  }
  return layout;
}

/** Positions an element in an overlay. It rotates around its top-left corner. */
export function applyLayout(el, layout) {
  el.style.left = `${layout.left}px`;
  el.style.top = `${layout.top}px`;
  el.style.transform = layout.rotation ? `rotate(${layout.rotation}deg)` : '';
  if (layout.fontSize !== undefined) el.style.fontSize = `${layout.fontSize}px`;
  if (layout.width !== undefined) {
    el.style.width = `${layout.width}px`;
    el.style.height = `${layout.height}px`;
  }
}

/** Draws a page's annotations, without interaction, e.g. on a thumbnail. */
export function renderStaticAnnotations(container, page, viewport, images) {
  container.replaceChildren(
    ...page.annotations.map((annotation) => {
      let el;
      if (annotation.type === 'text') {
        el = document.createElement('div');
        el.className = 'static-annotation static-text';
        el.textContent = annotation.text;
        el.style.color = annotation.color;
      } else {
        el = document.createElement('img');
        el.className = 'static-annotation static-image';
        el.alt = '';
        const image = images?.get(annotation.imageId);
        if (image) el.src = image.url;
      }
      applyLayout(el, layoutAnnotation(annotation, page, viewport));
      return el;
    }),
  );
}

/** Sizes a textarea to its content. */
function autosize(input) {
  input.style.width = '0px';
  input.style.height = '0px';
  // 2 px of room for the caret at the end of the longest line.
  input.style.width = `${input.scrollWidth + 2}px`;
  input.style.height = `${input.scrollHeight}px`;
  input.parentElement.classList.toggle('is-empty', input.value.length === 0);
}

/**
 * Interactive annotations on the main page view: select, drag, edit text,
 * nudge with the arrow keys, delete.
 *
 * Elements are keyed by annotation id and updated in place, so a text box
 * keeps its caret and focus while the model changes underneath it.
 */
export function createAnnotationLayer({ store, stage, scroll, viewer, editPages, getTextDefaults }) {
  const layer = document.createElement('div');
  layer.className = 'annotation-layer';
  stage.append(layer);

  /** @type {Map<string, { el: HTMLElement, input?: HTMLTextAreaElement, img?: HTMLImageElement, rotation: number }>} */
  const entries = new Map();
  /** Page and viewport the stage is currently laid out for. */
  let layout = null;
  let editingId = null;
  let drag = null;

  const selectedId = () => store.get().selectedAnnotationId;
  function select(id) {
    if (store.get().selectedAnnotationId !== id) store.set({ selectedAnnotationId: id });
  }

  const isReady = (page) =>
    Boolean(page && layout && layout.pageId === page.id && layout.rotation === page.rotation);

  const pageBounds = () => ({ width: layout.viewport.width, height: layout.viewport.height });

  // ---------- Rendering ----------

  function createEntry(annotation) {
    const el = document.createElement('div');
    el.className = `annotation annotation-${annotation.type}`;
    el.dataset.id = annotation.id;
    el.tabIndex = 0;
    const entry = { el, rotation: 0 };

    if (annotation.type === 'text') {
      el.setAttribute('role', 'group');
      el.title = 'Drag to move. Double-click or press Enter to edit. Delete removes it.';
      const input = document.createElement('textarea');
      input.className = 'annotation-input';
      input.readOnly = true;
      input.tabIndex = -1;
      input.rows = 1;
      input.wrap = 'off';
      input.spellcheck = false;
      input.placeholder = 'Type here';
      input.setAttribute('aria-label', 'Text');
      input.value = annotation.text;
      el.append(input);
      entry.input = input;
    } else {
      const img = document.createElement('img');
      img.className = 'annotation-img';
      img.alt = '';
      img.draggable = false;
      const handle = document.createElement('span');
      handle.className = 'resize-handle';
      handle.title = 'Drag to resize';
      el.append(img, handle);
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', 'Signature image');
      el.title = 'Drag to move, drag the corner (or press + / −) to resize. Delete removes it.';
      entry.img = img;
    }
    return entry;
  }

  function update(entry, annotation, page, state) {
    const box = layoutAnnotation(annotation, page, layout.viewport);
    entry.rotation = box.rotation;
    // Don't fight an element that is being dragged.
    if (drag?.id !== annotation.id) applyLayout(entry.el, box);
    entry.el.classList.toggle('is-selected', state.selectedAnnotationId === annotation.id);

    if (annotation.type === 'text') {
      entry.el.style.color = annotation.color;
      if (entry.input.value !== annotation.text && document.activeElement !== entry.input) {
        entry.input.value = annotation.text;
      }
      autosize(entry.input);
      entry.el.setAttribute('aria-label', `Text box: ${annotation.text || 'empty'}`);
    } else {
      const url = state.images.get(annotation.imageId)?.url;
      if (url && entry.img.getAttribute('src') !== url) entry.img.src = url;
      // The handle sits at the box's own bottom-right corner, wherever that
      // ends up on screen.
      entry.el.classList.toggle('is-sideways', box.rotation === 90 || box.rotation === 270);
    }
  }

  function sync() {
    const state = store.get();
    const page = currentPage(state);
    const annotations = isReady(page) ? page.annotations : [];
    const seen = new Set();

    for (const annotation of annotations) {
      seen.add(annotation.id);
      let entry = entries.get(annotation.id);
      if (!entry) {
        entry = createEntry(annotation);
        entries.set(annotation.id, entry);
        layer.append(entry.el);
      }
      update(entry, annotation, page, state);
    }

    for (const [id, entry] of entries) {
      if (seen.has(id)) continue;
      if (id === editingId) editingId = null;
      if (drag?.id === id) drag = null;
      entry.el.remove();
      entries.delete(id);
    }
  }

  // ---------- Editing text ----------

  function startEditing(id) {
    const entry = entries.get(id);
    if (!entry?.input) return;
    if (editingId && editingId !== id) stopEditing({ refocus: false });
    editingId = id;
    select(id);
    entry.el.classList.add('is-editing');
    entry.input.readOnly = false;
    entry.input.tabIndex = 0;
    entry.input.focus({ preventScroll: true });
    const end = entry.input.value.length;
    entry.input.setSelectionRange(end, end);
  }

  /** Leaves edit mode. A text box left empty is removed. */
  function stopEditing({ refocus }) {
    const id = editingId;
    if (!id) return;
    editingId = null;
    const entry = entries.get(id);
    if (!entry) return;
    entry.el.classList.remove('is-editing');
    entry.input.readOnly = true;
    entry.input.tabIndex = -1;
    if (!entry.input.value.trim()) {
      remove(id);
      return;
    }
    if (refocus) entry.el.focus({ preventScroll: true });
  }

  function remove(id) {
    editPages((pages) => removeAnnotation(pages, id), {
      selectedAnnotationId: selectedId() === id ? null : selectedId(),
    });
  }

  // ---------- Moving ----------

  function clampToPage(entry, position) {
    const size = { width: entry.el.offsetWidth, height: entry.el.offsetHeight };
    return clampBoxPosition(position, size, entry.rotation, pageBounds());
  }

  function commitPosition(id, { left, top }) {
    const [x, y] = layout.viewport.convertToPdfPoint(left, top);
    editPages((pages) => updateAnnotation(pages, id, { x, y }));
  }

  function startDrag(event, id) {
    const entry = entries.get(id);
    drag = {
      id,
      entry,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: parseFloat(entry.el.style.left),
      top: parseFloat(entry.el.style.top),
      moved: false,
      position: null,
    };
    entry.el.setPointerCapture(event.pointerId);
  }

  function endDrag(event, commit) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { id, entry, moved, position } = drag;
    drag = null;
    entry.el.classList.remove('is-dragging');
    if (commit && moved && position) commitPosition(id, position);
    else sync(); // put it back
  }

  // ---------- Resizing images ----------

  let resize = null;

  function startResize(event, id) {
    const entry = entries.get(id);
    resize = {
      id,
      entry,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: entry.el.offsetWidth,
      height: entry.el.offsetHeight,
      position: { left: parseFloat(entry.el.style.left), top: parseFloat(entry.el.style.top) },
      factor: 1,
    };
    entry.el.setPointerCapture(event.pointerId);
    entry.el.classList.add('is-resizing');
  }

  /** Limits a scale factor to the minimum size and the page bounds. */
  function limitFactor(entry, position, width, height, factor) {
    const min = MIN_IMAGE_SIZE / Math.min(width, height);
    const max = maxScaleWithinBounds(position, { width, height }, entry.rotation, pageBounds());
    return Math.max(Math.min(min, max), Math.min(factor, max));
  }

  function moveResize(event) {
    const { entry, width, height, position } = resize;
    // Pointer movement in the box's own (possibly rotated) axes.
    const radians = (-entry.rotation * Math.PI) / 180;
    const dx = event.clientX - resize.startX;
    const dy = event.clientY - resize.startY;
    const along = dx * Math.cos(radians) - dy * Math.sin(radians);
    const down = dx * Math.sin(radians) + dy * Math.cos(radians);
    // Keep the aspect ratio: follow whichever side grew more.
    const wanted = Math.max((width + along) / width, (height + down) / height);
    resize.factor = limitFactor(entry, position, width, height, wanted);
    entry.el.style.width = `${width * resize.factor}px`;
    entry.el.style.height = `${height * resize.factor}px`;
  }

  function commitSize(id, cssWidth, cssHeight) {
    const scale = viewportScale(layout.viewport);
    editPages((pages) => updateAnnotation(pages, id, { width: cssWidth / scale, height: cssHeight / scale }));
  }

  function endResize(event, commit) {
    if (!resize || event.pointerId !== resize.pointerId) return false;
    const { id, entry, width, height, factor } = resize;
    resize = null;
    entry.el.classList.remove('is-resizing');
    if (commit && factor !== 1) commitSize(id, width * factor, height * factor);
    else sync();
    return true;
  }

  /** Grows or shrinks an image by `factor` from the keyboard. */
  function scaleBy(id, factor) {
    const entry = entries.get(id);
    const position = { left: parseFloat(entry.el.style.left), top: parseFloat(entry.el.style.top) };
    const width = entry.el.offsetWidth;
    const height = entry.el.offsetHeight;
    const limited = limitFactor(entry, position, width, height, factor);
    commitSize(id, width * limited, height * limited);
  }

  function nudge(id, dx, dy) {
    const entry = entries.get(id);
    const position = clampToPage(entry, {
      left: parseFloat(entry.el.style.left) + dx,
      top: parseFloat(entry.el.style.top) + dy,
    });
    commitPosition(id, position);
  }

  // ---------- Events ----------

  layer.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const el = event.target.closest('.annotation');
    if (!el) return;
    const id = el.dataset.id;
    // Inside a text box being edited, the press places the caret.
    if (id === editingId && event.target === entries.get(id)?.input) return;
    event.preventDefault(); // no native text selection or image drag
    select(id);
    el.focus({ preventScroll: true });
    if (event.target.closest('.resize-handle')) startResize(event, id);
    else startDrag(event, id);
  });

  layer.addEventListener('pointermove', (event) => {
    if (resize && event.pointerId === resize.pointerId) {
      moveResize(event);
      return;
    }
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    drag.entry.el.classList.add('is-dragging');
    drag.position = clampToPage(drag.entry, { left: drag.left + dx, top: drag.top + dy });
    drag.entry.el.style.left = `${drag.position.left}px`;
    drag.entry.el.style.top = `${drag.position.top}px`;
  });

  layer.addEventListener('pointerup', (event) => endResize(event, true) || endDrag(event, true));
  layer.addEventListener('pointercancel', (event) => endResize(event, false) || endDrag(event, false));

  layer.addEventListener('dblclick', (event) => {
    const el = event.target.closest('.annotation-text');
    if (el) startEditing(el.dataset.id);
  });

  layer.addEventListener('input', (event) => {
    const input = event.target;
    if (!input.classList.contains('annotation-input')) return;
    const id = input.closest('.annotation').dataset.id;
    autosize(input);
    editPages((pages) => updateAnnotation(pages, id, { text: input.value }));
  });

  layer.addEventListener('focusout', (event) => {
    const id = event.target.closest('.annotation')?.dataset.id;
    if (id && id === editingId && event.target === entries.get(id)?.input) {
      stopEditing({ refocus: false });
    }
  });

  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  layer.addEventListener('keydown', (event) => {
    const el = event.target.closest('.annotation');
    if (!el) return;
    const id = el.dataset.id;

    if (id === editingId) {
      const finish = event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey));
      if (finish) {
        event.preventDefault();
        stopEditing({ refocus: true });
      }
      return;
    }
    if (event.target !== el || event.altKey || event.ctrlKey || event.metaKey) return;

    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      remove(id);
    } else if (event.key === 'Enter' && el.classList.contains('annotation-text')) {
      event.preventDefault();
      startEditing(id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      select(null);
      el.blur();
    } else if (['+', '=', '-'].includes(event.key) && el.classList.contains('annotation-image')) {
      event.preventDefault();
      scaleBy(id, event.key === '-' ? 1 / 1.1 : 1.1);
    } else if (ARROWS[event.key]) {
      event.preventDefault();
      // 1 pt per press, 10 pt with Shift, in screen directions.
      const step = (event.shiftKey ? 10 : 1) * viewportScale(layout.viewport);
      const [dx, dy] = ARROWS[event.key];
      nudge(id, dx * step, dy * step);
    }
  });

  // A press on the page or the gray area around it clears the selection.
  scroll.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.annotation') && selectedId()) select(null);
  });

  // ---------- Wiring ----------

  store.subscribe((state, prev) => {
    if (
      currentPage(state) !== currentPage(prev) ||
      state.selectedAnnotationId !== prev.selectedAnnotationId
    ) {
      sync();
    }
  });

  viewer.onViewportChange((viewport, page) => {
    layout = { viewport, pageId: page.id, rotation: page.rotation };
    sync();
  });

  /** Center of the visible part of the page, in stage coordinates. */
  function visibleCenter() {
    const s = stage.getBoundingClientRect();
    const v = scroll.getBoundingClientRect();
    const left = Math.max(s.left, v.left);
    const right = Math.min(s.right, v.right);
    const top = Math.max(s.top, v.top);
    const bottom = Math.min(s.bottom, v.bottom);
    return { x: (left + right) / 2 - s.left, y: (top + bottom) / 2 - s.top };
  }

  return {
    /** Adds an empty text box in the middle of the visible page and focuses it. */
    addText() {
      const page = currentPage(store.get());
      if (!isReady(page)) return;
      const { fontSize, color } = getTextDefaults();
      const scale = viewportScale(layout.viewport);
      const width = 4.6 * fontSize * scale; // about the width of "Type here"
      const height = TEXT_LINE_HEIGHT * fontSize * scale;
      const center = visibleCenter();
      const position = clampBoxPosition(
        { left: center.x - width / 2, top: center.y - height / 2 },
        { width, height },
        0,
        pageBounds(),
      );
      const [x, y] = layout.viewport.convertToPdfPoint(position.left, position.top);
      // Matching the page rotation makes the text upright on screen.
      const annotation = { id: nextId('a'), type: 'text', x, y, rotation: page.rotation, text: '', fontSize, color };
      editPages((pages) => addAnnotation(pages, page.id, annotation), { selectedAnnotationId: annotation.id });
      startEditing(annotation.id);
    },

    /**
     * Places an image in the middle of the visible page, upright on screen,
     * at most 2.5 in wide and 40% of the page.
     * @param {{ id: string, width: number, height: number }} image - pixels
     */
    addImage(image) {
      const page = currentPage(store.get());
      if (!isReady(page)) return;
      const scale = viewportScale(layout.viewport);
      const width = Math.min(DEFAULT_IMAGE_WIDTH, displaySize(page).width * 0.4,
        (displaySize(page).height * 0.4 * image.width) / image.height);
      const height = (width * image.height) / image.width;
      const center = visibleCenter();
      const position = clampBoxPosition(
        { left: center.x - (width * scale) / 2, top: center.y - (height * scale) / 2 },
        { width: width * scale, height: height * scale },
        0,
        pageBounds(),
      );
      const [x, y] = layout.viewport.convertToPdfPoint(position.left, position.top);
      const annotation = {
        id: nextId('a'), type: 'image', imageId: image.id, x, y, rotation: page.rotation, width, height,
      };
      editPages((pages) => addAnnotation(pages, page.id, annotation), { selectedAnnotationId: annotation.id });
      entries.get(annotation.id)?.el.focus({ preventScroll: true });
    },

    /** Removes the selected annotation, if any. */
    removeSelected() {
      const id = selectedId();
      if (id) remove(id);
    },
  };
}
