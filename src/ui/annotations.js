import { clampBoxPosition, maxScaleWithinBounds, offsetAlongAxes, screenRotation, viewportScale } from '../geometry.js';
import { addAnnotation, displaySize, findAnnotation, nextId, removeAnnotation, updateAnnotation } from '../model.js';
import { regionFromTextItem } from '../pdf/text-layout.js';
import { DEFAULT_FONT, TEXT_LINE_HEIGHT, cssFont, metricsFor } from '../text.js';
import { currentPage } from './viewer.js';

const DRAG_THRESHOLD = 3; // CSS px a press must move before it becomes a drag
const MIN_IMAGE_SIZE = 12; // CSS px, shortest side while resizing
const DEFAULT_IMAGE_WIDTH = 180; // points (2.5 in), for a newly placed image

/** Position, size and rotation of an annotation in a viewport's CSS pixels. */
export function layoutAnnotation(annotation, page, viewport) {
  const [left, top] = viewport.convertToViewportPoint(annotation.x, annotation.y);
  const scale = viewportScale(viewport);
  const layout = { left, top, rotation: screenRotation(annotation.rotation, page.rotation) };
  if (annotation.type === 'text') {
    layout.fontSize = annotation.fontSize * scale;
    layout.scaleX = annotation.scaleX ?? 1;
  }
  if (annotation.type === 'image') {
    layout.width = annotation.width * scale;
    layout.height = annotation.height * scale;
  }
  return layout;
}

/** Sets the CSS font of a text annotation's element. */
export function applyFont(el, annotation) {
  const { family, weight, style } = cssFont(annotation.font);
  el.style.fontFamily = family;
  el.style.fontWeight = weight;
  el.style.fontStyle = style;
}

/** Fields that make up how a text annotation looks and where it is. */
const TEXT_FIELDS = ['text', 'font', 'fontSize', 'color', 'x', 'y', 'scaleX', 'fitWidth', 'wordSpacing'];

/**
 * Word spacing (em) that justified text boxes last had, by annotation and
 * text, for drawing them where layout can't wait (thumbnails).
 */
const wordSpacings = new Map();
const spacingKey = (annotation) => `${annotation.id}\u0000${annotation.text}\u0000${annotation.font}\u0000${annotation.fontSize}\u0000${annotation.scaleX ?? 1}`;

/**
 * Positions an element in an overlay. It rotates around its top-left
 * corner; text can also be stretched or narrowed along its lines.
 */
export function applyLayout(el, layout) {
  el.style.left = `${layout.left}px`;
  el.style.top = `${layout.top}px`;
  const transforms = [];
  if (layout.rotation) transforms.push(`rotate(${layout.rotation}deg)`);
  if (layout.scaleX && layout.scaleX !== 1) transforms.push(`scaleX(${layout.scaleX})`);
  el.style.transform = transforms.join(' ');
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
        el.dir = 'auto';
        el.textContent = annotation.text;
        el.style.color = annotation.color;
        applyFont(el, annotation);
        const spacing = annotation.fitWidth ? wordSpacings.get(spacingKey(annotation)) : annotation.wordSpacing;
        if (spacing) el.style.wordSpacing = `${spacing}em`;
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

/**
 * Sizes a textarea to its content. Its padding (see styles.css) gives the
 * caret room at the end of lines, and tall scripts room above and below,
 * without moving the text.
 */
function autosize(input) {
  input.style.width = '0px';
  input.style.height = '0px';
  input.style.width = `${input.scrollWidth}px`;
  input.style.height = `${input.scrollHeight}px`;
  input.parentElement.classList.toggle('is-empty', input.value.length === 0);
}

/**
 * Interactive annotations on the main page view: select, drag, edit text,
 * nudge with the arrow keys, delete.
 *
 * Text that was already in the PDF is edited through "replacement" text
 * annotations: they carry `replaces: { region, text }`, which erases the
 * original characters (see pdf/edit-text.js). Deleting a replacement's
 * text deletes the original text; "Restore" removes the replacement.
 *
 * Elements are keyed by annotation id and updated in place, so a text box
 * keeps its caret and focus while the model changes underneath it.
 *
 * @param {object} options
 * @param {(page: object, region: object) => { editable: boolean, reason?: string, font?: string, color?: string }} options.inspectExistingText
 * @param {() => object} options.getTextMetrics - measured baselines per font
 * @param {(message: string) => void} options.notify
 * @param {(page: object, region: object) => Promise<{ path: number[], box: number[], color: string } | null>} [options.findImageUnder]
 *   - the image under invisible text (a scanned page's text layer)
 * @param {{ attach: (input: HTMLTextAreaElement) => void, detach: () => void }} [options.typing]
 *   - helps with typing while a text box is edited (Hinglish typing, hinglish-input.js)
 * @param {(annotation: object) => Promise<number>} [options.justify] - the word spacing (em)
 *   that makes a justified text box span its width (text/layout.js layoutAnnotationText)
 * @param {(original: object) => Promise<{ scaleX: number, fitWidth: number | null, wordSpacing: number }>} [options.matchExisting]
 *   - how wide to draw the replacement for existing text (text/match.js)
 */
export function createAnnotationLayer({
  store, stage, scroll, viewer, editPages, getTextDefaults, inspectExistingText, getTextMetrics, notify, findImageUnder, typing,
  justify, matchExisting,
}) {
  const layer = document.createElement('div');
  layer.className = 'annotation-layer';
  stage.append(layer);

  /** @type {Map<string, { el: HTMLElement, input?: HTMLTextAreaElement, img?: HTMLImageElement, rotation: number }>} */
  const entries = new Map();
  /** Page and viewport the stage is currently laid out for. */
  let layout = null;
  let editingId = null;
  let drag = null;
  let editTextMode = false;
  /**
   * Existing text the user opened but may not have changed yet:
   * { id, snapshot, dirtyBefore }. If it is left unchanged, the original
   * text comes back as it was.
   */
  let pendingExisting = null;
  /**
   * Paper colour behind new replacement boxes, by annotation id. Until the
   * page is drawn again without the old text, the box covers it with this,
   * so the old and the new text never show on top of each other.
   */
  const masks = new Map();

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
      input.dir = 'auto'; // right-to-left scripts align right, as in the PDF
      input.spellcheck = false;
      // Deleted existing text shows the original, struck through.
      input.placeholder = annotation.replaces ? annotation.replaces.text : 'Type here';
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
      applyFont(entry.el, annotation);
      if (entry.input.value !== annotation.text && document.activeElement !== entry.input) {
        entry.input.value = annotation.text;
      }
      updateSpacing(entry, annotation);
      autosize(entry.input);
      const replacement = Boolean(annotation.replaces);
      entry.el.classList.toggle('is-replacement', replacement);
      const paper = masks.get(annotation.id);
      entry.el.style.backgroundColor = paper ?? '';
      entry.el.classList.toggle('is-masking', Boolean(paper));
      entry.el.classList.toggle('is-erased', replacement && annotation.text === '');
      const label = replacement
        ? annotation.text ? `Edited text: ${annotation.text}` : `Deleted text: ${annotation.replaces.text}`
        : `Text box: ${annotation.text || 'empty'}`;
      entry.el.setAttribute('aria-label', label);
    } else {
      const url = state.images.get(annotation.imageId)?.url;
      if (url && entry.img.getAttribute('src') !== url) entry.img.src = url;
      // The handle sits at the box's own bottom-right corner, wherever that
      // ends up on screen.
      entry.el.classList.toggle('is-sideways', box.rotation === 90 || box.rotation === 270);
    }
  }

  /** The text's own word spacing, or for justified text, what its current text needs. */
  function updateSpacing(entry, annotation) {
    const key = spacingKey(annotation);
    const apply = (spacing) => {
      entry.input.style.wordSpacing = spacing ? `${spacing}em` : '';
      autosize(entry.input);
    };
    if (!annotation.fitWidth || !justify) {
      entry.spacingKey = null;
      apply(annotation.fitWidth ? 0 : annotation.wordSpacing ?? 0);
      return;
    }
    if (wordSpacings.has(key)) {
      apply(wordSpacings.get(key));
      return;
    }
    entry.spacingKey = key;
    justify(annotation).then((spacing) => {
      wordSpacings.set(key, spacing);
      if (wordSpacings.size > 500) wordSpacings.delete(wordSpacings.keys().next().value);
      // Only if the text hasn't changed since.
      if (entry.spacingKey === key) apply(spacing);
    }).catch(() => {});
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
      masks.delete(id);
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
    typing?.attach(entry.input);
  }

  const annotationById = (id) => findAnnotation(store.get().pages, id)?.annotation ?? null;

  /**
   * Leaves edit mode. A new text box left empty is removed; edited existing
   * text left empty stays, as deleted text.
   */
  function stopEditing({ refocus }) {
    const id = editingId;
    if (!id) return;
    editingId = null;
    const entry = entries.get(id);
    if (!entry) return;
    // A word still being typed is finished first.
    typing?.detach();
    entry.el.classList.remove('is-editing');
    entry.input.readOnly = true;
    entry.input.tabIndex = -1;
    if (!entry.input.value.trim() && !annotationById(id)?.replaces) {
      remove(id);
      return;
    }
    if (refocus) entry.el.focus({ preventScroll: true });
  }

  /**
   * Deletes an annotation. For edited existing text, this deletes the text:
   * the replacement stays, empty, so the original stays erased and can be
   * restored.
   */
  function remove(id) {
    if (annotationById(id)?.replaces) {
      editPages((pages) => updateAnnotation(pages, id, { text: '' }));
      if (pendingExisting?.id === id) pendingExisting = null; // a deliberate change
      notify('Text deleted. Select it with Edit text on to restore it.');
      return;
    }
    editPages((pages) => removeAnnotation(pages, id), {
      selectedAnnotationId: selectedId() === id ? null : selectedId(),
    });
  }

  /** Brings back the original text an edit replaced. */
  function restore(id) {
    if (!annotationById(id)?.replaces) return;
    if (editingId === id) editingId = null;
    if (pendingExisting?.id === id) pendingExisting = null;
    editPages((pages) => removeAnnotation(pages, id), {
      selectedAnnotationId: selectedId() === id ? null : selectedId(),
    });
  }

  /** Puts unchanged existing text back as it was, so nothing changes in the file. */
  function settlePending() {
    const pending = pendingExisting;
    if (!pending || pending.id === editingId) return;
    pendingExisting = null;
    const current = annotationById(pending.id);
    if (!current) return;
    const unchanged = TEXT_FIELDS.every((key) => current[key] === pending.snapshot[key]);
    if (!unchanged) return;
    editPages((pages) => removeAnnotation(pages, pending.id), {
      dirty: pending.dirtyBefore,
      selectedAnnotationId: selectedId() === pending.id ? null : selectedId(),
    });
  }

  /**
   * Opens a replacement text box over existing text: the same words at the
   * same baseline and size. `replaces` says what disappears from the page.
   */
  function createReplacement(page, { text, region, font, color, replaces, scaleX = 1, fitWidth = null, wordSpacing = 0 }) {
    const fontSize = region.size;
    const rotation = ((Math.atan2(region.direction[1], region.direction[0]) * 180) / Math.PI + 360) % 360;
    const { baseline } = metricsFor(getTextMetrics(), font);
    // The box's top-left corner sits one baseline above the original baseline.
    const topLeft = offsetAlongAxes({ x: region.origin[0], y: region.origin[1] }, rotation, 0, -baseline * fontSize);
    const annotation = {
      id: nextId('a'),
      type: 'text',
      x: topLeft.x,
      y: topLeft.y,
      rotation,
      text,
      fontSize,
      color,
      font,
      replaces,
      ...(scaleX !== 1 ? { scaleX } : {}),
      ...(fitWidth ? { fitWidth } : {}),
      ...(wordSpacing ? { wordSpacing } : {}),
    };
    const dirtyBefore = store.get().dirty;
    editPages((pages) => addAnnotation(pages, page.id, annotation), { selectedAnnotationId: annotation.id });
    pendingExisting = { id: annotation.id, snapshot: annotation, dirtyBefore };
    // The canvas still shows the old text, until it is drawn again.
    const entry = entries.get(annotation.id);
    const paper = entry ? paperAround(entry.el) : null;
    if (paper) {
      masks.set(annotation.id, paper);
      sync();
    }
    startEditing(annotation.id);
  }

  /**
   * Starts editing a piece of the page's existing text, in the closest
   * standard font. The original characters disappear from the page.
   */
  async function editExisting(item) {
    const page = currentPage(store.get());
    if (!isReady(page)) return;
    const region = regionFromTextItem(item);
    const result = inspectExistingText(page, region);
    if (result.editable) {
      // Drawn as wide as the original font draws it, and as the line was.
      const look = matchExisting
        ? await matchExisting({
          text: item.str,
          font: result.font,
          size: region.size,
          glyphWidth: result.glyphWidth,
          spaceWidth: result.spaceWidth,
          spaces: result.spaces,
          length: region.length,
        })
          .catch(() => ({}))
        : {};
      const still = currentPage(store.get());
      if (still?.id !== page.id || !isReady(still)) return;
      createReplacement(still, {
        text: item.str,
        region,
        font: result.font,
        color: result.color,
        scaleX: look.scaleX ?? 1,
        fitWidth: look.fitWidth ?? null,
        wordSpacing: look.wordSpacing ?? 0,
        replaces: { region, text: item.str },
      });
      return;
    }
    if (result.invisible && findImageUnder) {
      // A scanned page's text layer: what shows is the picture of the text,
      // so that is what gets edited, along with the invisible text.
      const image = await findImageUnder(page, region);
      const still = currentPage(store.get());
      if (image && still?.id === page.id && isReady(still)) {
        createReplacement(still, {
          text: item.str,
          region,
          font: DEFAULT_FONT,
          color: image.color,
          replaces: { region, text: item.str, image: { path: image.path, box: image.box, core: image.core } },
        });
        return;
      }
    }
    notify(result.reason);
  }

  /** Starts editing a line of text found in an image. */
  function editImageText(line) {
    const page = currentPage(store.get());
    if (!isReady(page)) return;
    createReplacement(page, {
      text: line.text,
      region: line.region,
      font: line.font ?? DEFAULT_FONT,
      color: line.color,
      scaleX: line.scaleX ?? 1,
      fitWidth: line.fitWidth ?? null,
      wordSpacing: line.wordSpacing ?? 0,
      replaces: { text: line.text, image: { path: line.path, box: line.box, core: line.core } },
    });
  }

  // ---------- Moving ----------

  function clampToPage(entry, position) {
    const scaleX = annotationById(entry.el.dataset.id)?.scaleX ?? 1;
    const size = { width: entry.el.offsetWidth * scaleX, height: entry.el.offsetHeight };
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
    if (commit && moved && position) {
      commitPosition(id, position);
    } else {
      sync(); // put it back
      // With Edit text on, a click on a text box starts typing in it.
      if (commit && !moved && editTextMode && entry.input) startEditing(id);
    }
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
    // Leaving existing text unchanged puts the original back.
    if (pendingExisting && state.selectedAnnotationId !== pendingExisting.id) settlePending();
  });

  viewer.onViewportChange((viewport, page) => {
    layout = { viewport, pageId: page.id, rotation: page.rotation };
    sync();
  });
  // A canvas drawn without the old text: the boxes over it needn't hide it.
  viewer.onRendered((page) => {
    for (const annotation of page.annotations) masks.delete(annotation.id);
    sync();
  });

  /**
   * The colour of the paper around an element, as the canvas shows it now:
   * the median of a thin ring of pixels just outside the element's box.
   */
  function paperAround(el) {
    const canvas = viewer.getCanvas();
    if (!canvas) return null;
    const area = canvas.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (!area.width || !area.height || !box.width || !box.height) return null;
    const sx = canvas.width / area.width;
    const sy = canvas.height / area.height;
    const gap = 3; // CSS pixels between the box and the ring
    const x0 = Math.max(0, Math.floor((box.left - area.left - gap) * sx));
    const y0 = Math.max(0, Math.floor((box.top - area.top - gap) * sy));
    const x1 = Math.min(canvas.width, Math.ceil((box.right - area.left + gap) * sx));
    const y1 = Math.min(canvas.height, Math.ceil((box.bottom - area.top + gap) * sy));
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < 3 || h < 3) return null;
    let data;
    try {
      ({ data } = canvas.getContext('2d').getImageData(x0, y0, w, h));
    } catch {
      return null; // a canvas that can't be read
    }
    // Two pixels deep: the first and last two rows, and the first and last
    // two pixels of the rows between.
    const channels = [[], [], []];
    const take = (x, y) => {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) channels[c].push(data[i + c]);
    };
    for (let y = 0; y < h; y++) {
      if (y < 2 || y >= h - 2) {
        for (let x = 0; x < w; x++) take(x, y);
      } else {
        for (const x of [0, 1, w - 2, w - 1]) take(x, y);
      }
    }
    const median = (values) => values.sort((a, b) => a - b)[values.length >> 1];
    return `rgb(${channels.map(median).join(' ')})`;
  }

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
      const { fontSize, color, font } = getTextDefaults();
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
      const annotation = { id: nextId('a'), type: 'text', x, y, rotation: page.rotation, text: '', fontSize, color, font };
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

    editExisting,
    editImageText,

    /** Brings back the original of the selected edited text. */
    restoreSelected() {
      const id = selectedId();
      if (id) restore(id);
    },

    /** With Edit text on, deleted text shows and a click on text edits it. */
    setEditTextMode(on) {
      editTextMode = on;
    },

    /** Finishes typing and drops unchanged edits, e.g. before downloading. */
    settle() {
      if (editingId) stopEditing({ refocus: false });
      settlePending();
    },
  };
}
