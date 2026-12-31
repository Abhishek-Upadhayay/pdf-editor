import { cssFont, fontName } from '../text.js';

/**
 * Draws text in one of the editor's styles, as ink (0 paper to 1 ink), for
 * comparing with pictures of text (ocr/font-match.js). Uses the same fonts
 * as text boxes, so a style that matches on paper matches on the page.
 */
export function createFontRenderer() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  // Canvas fonts can't read CSS variables: put the fallback fonts in.
  const stackOf = (css) => {
    const fallbacks = document.documentElement.style.getPropertyValue('--pdfe-fallbacks').trim();
    return css.replace('var(--pdfe-fallbacks)', fallbacks || 'sans-serif');
  };

  /**
   * @param {string} text
   * @param {{ family: string, bold: boolean, italic: boolean }} style
   * @param {number} size - pixels
   */
  return async function render(text, style, size) {
    const { family, weight, style: slant } = cssFont(fontName(style.family, style));
    const font = `${slant} ${weight} ${size.toFixed(2)}px ${stackOf(family)}`;
    await document.fonts.load(font, text).catch(() => {});
    context.font = font;
    context.fontKerning = 'none';
    const metrics = context.measureText(text);
    const pad = Math.ceil(size * 0.2) + 2;
    const width = Math.max(1, Math.ceil(metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight) + 2 * pad);
    const height = Math.max(1, Math.ceil(metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent) + 2 * pad);
    canvas.width = width;
    canvas.height = height;
    context.font = font; // resizing resets the context
    context.fontKerning = 'none';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.fillStyle = '#000';
    context.fillText(text, pad + metrics.actualBoundingBoxLeft, pad + metrics.actualBoundingBoxAscent);
    const { data } = context.getImageData(0, 0, width, height);
    const ink = new Float32Array(width * height);
    for (let i = 0; i < ink.length; i++) ink[i] = (255 - data[i * 4]) / 255;
    return { data: ink, width, height };
  };
}
