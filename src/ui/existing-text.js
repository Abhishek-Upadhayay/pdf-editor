/**
 * Clickable outlines over the text already in the page, shown while
 * "Edit text" is on. Clicking one asks to edit that piece of text.
 * Positions come from PDF.js's text content of the page as rendered, so
 * text that was already edited is no longer offered.
 */

const DEFAULT_ASCENT = 0.85;
const DEFAULT_DESCENT = -0.2;

/** Screen box (CSS px, rotated around its top-left corner) of a text item. */
export function textItemBox(item, style, viewport) {
  const [a, b, c, d, e, f] = item.transform;
  const scaleX = Math.hypot(a, b) || 1;
  const size = Math.hypot(c, d) || scaleX;
  const u = [a / scaleX, b / scaleX];
  const v = [c / size, d / size];
  const ascent = style?.ascent || DEFAULT_ASCENT;
  const descent = style?.descent || DEFAULT_DESCENT;
  const topLeft = [e + v[0] * ascent * size, f + v[1] * ascent * size];
  const topRight = [topLeft[0] + u[0] * item.width, topLeft[1] + u[1] * item.width];
  const bottomLeft = [e + v[0] * descent * size, f + v[1] * descent * size];
  const [x0, y0] = viewport.convertToViewportPoint(...topLeft);
  const [x1, y1] = viewport.convertToViewportPoint(...topRight);
  const [x2, y2] = viewport.convertToViewportPoint(...bottomLeft);
  return {
    left: x0,
    top: y0,
    width: Math.hypot(x1 - x0, y1 - y0),
    height: Math.hypot(x2 - x0, y2 - y0),
    rotation: (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI,
  };
}

const sameMatrix = (a, b) => [0, 1, 2, 3].every((i) => Math.abs(a.transform[i] - b.transform[i]) <= 1e-3 * Math.abs(a.transform[3] || 1));

/**
 * PDF.js reports each word of monospaced text as its own item, because a
 * monospaced space is wider than it expects between words. Words that
 * follow each other on one line, one space apart, are joined again so a
 * line can be edited at once. Other fonts are left alone: there, a gap
 * that wide usually separates table columns.
 */
export function mergeMonospacedWords(items, styles) {
  const out = [];
  for (const item of items) {
    const previous = out.at(-1);
    if (previous && styles[item.fontName]?.fontFamily === 'monospace' && previous.fontName === item.fontName && sameMatrix(previous, item)) {
      const [a, b, c, d, e, f] = previous.transform;
      const scaleX = Math.hypot(a, b) || 1;
      const size = Math.hypot(c, d) || scaleX;
      const offset = [item.transform[4] - e, item.transform[5] - f];
      const along = (offset[0] * a + offset[1] * b) / scaleX;
      const across = (offset[0] * c + offset[1] * d) / size;
      const gap = along - previous.width;
      if (Math.abs(across) < 0.1 * size && gap > -0.25 * size && gap < 0.7 * size) {
        out[out.length - 1] = {
          ...previous,
          str: `${previous.str}${gap > 0.1 * size ? ' ' : ''}${item.str}`,
          width: along + item.width,
        };
        continue;
      }
    }
    out.push(item);
  }
  return out;
}

/** Text items worth offering: visible characters, horizontal writing. */
export function editableItems(content) {
  const visible = content.items.filter(
    (item) => typeof item.str === 'string' && item.str.trim() && item.width > 0 && !content.styles[item.fontName]?.vertical,
  );
  return mergeMonospacedWords(visible, content.styles);
}

export function createExistingTextLayer({ stage, viewer, onPick }) {
  const layer = document.createElement('div');
  layer.className = 'existing-text-layer';
  layer.hidden = true;
  stage.append(layer);

  let enabled = false;
  let latest = null; // { viewport, pdfPage }
  let token = 0;

  async function draw() {
    const my = ++token;
    if (!enabled || !latest) {
      layer.replaceChildren();
      return;
    }
    const { viewport, pdfPage } = latest;
    let content;
    try {
      content = await pdfPage.getTextContent();
    } catch {
      return; // the page was replaced while reading it
    }
    if (my !== token) return;

    const items = editableItems(content);
    layer.replaceChildren(
      ...items.map((item) => {
        const box = textItemBox(item, content.styles[item.fontName], viewport);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'existing-text';
        button.setAttribute('aria-label', `Edit text: ${item.str}`);
        Object.assign(button.style, {
          left: `${box.left}px`,
          top: `${box.top}px`,
          width: `${box.width}px`,
          height: `${box.height}px`,
          transform: box.rotation ? `rotate(${box.rotation}deg)` : '',
        });
        button.addEventListener('click', () => onPick(item));
        return button;
      }),
    );
    layer.dataset.ready = 'true';
  }

  viewer.onViewportChange((viewport, page, pdfPage) => {
    latest = { viewport, pdfPage };
    layer.dataset.ready = 'false';
    draw();
  });

  return {
    setEnabled(on) {
      enabled = on;
      layer.hidden = !on;
      stage.classList.toggle('is-editing-text', on);
      draw();
    },
    get enabled() {
      return enabled;
    },
  };
}
