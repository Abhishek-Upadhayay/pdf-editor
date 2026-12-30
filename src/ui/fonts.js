import { SCREEN_FAMILY } from '../text.js';
import { FontCatalog, cssUnicodeRange, standardCatalog } from '../text/catalog.js';

/**
 * Loads the font catalog (public/fonts/fonts.json) and registers every font
 * with the browser, each limited to exactly the characters it draws in the
 * PDF. Font files download only when text needs them.
 *
 * Also provides the font files themselves, parsed with fontkit, for laying
 * out and embedding text.
 */

const base = () => new URL(`${import.meta.env.BASE_URL}fonts/`, window.location.href).href;

const STYLE_DESCRIPTORS = {
  regular: { weight: '400', style: 'normal' },
  bold: { weight: '700', style: 'normal' },
  italic: { weight: '400', style: 'italic' },
  boldItalic: { weight: '700', style: 'italic' },
};

function register(family, file, ranges, descriptors) {
  if (ranges.length === 0) return;
  const face = new FontFace(family, `url("${base()}${file}")`, { ...descriptors, unicodeRange: cssUnicodeRange(ranges), display: 'block' });
  document.fonts.add(face);
}

let catalogPromise = null;

/**
 * The font catalog, once its fonts are registered. Falls back to the
 * standard PDF fonts (Latin-1) if the catalog can't be loaded.
 * @returns {Promise<FontCatalog>}
 */
export function loadFonts() {
  catalogPromise ??= (async () => {
    let catalog;
    try {
      const response = await fetch(`${base()}fonts.json`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      catalog = new FontCatalog(await response.json());
    } catch (error) {
      console.warn('Fonts for other scripts are not available; text is limited to Latin-1.', error);
      return standardCatalog();
    }

    for (const [family, styles] of Object.entries(catalog.latin)) {
      for (const [key, entry] of Object.entries(styles)) register(SCREEN_FAMILY[family], entry.file, entry.ranges, STYLE_DESCRIPTORS[key]);
    }
    const families = [];
    for (const fallback of catalog.fallback) {
      const family = `PDFE ${fallback.role}`;
      families.push(`'${family}'`);
      register(family, fallback.files.regular, fallback.ranges, { weight: '400', style: 'normal' });
      if (fallback.files.bold) register(family, fallback.files.bold, fallback.ranges, { weight: '700', style: 'normal' });
    }
    if (families.length) document.documentElement.style.setProperty('--pdfe-fallbacks', families.join(', '));
    return catalog;
  })();
  return catalogPromise;
}

const parsed = new Map();

/** A font file from /fonts, parsed with fontkit (loaded on first use). */
export function getFont(file) {
  if (!parsed.has(file)) {
    const promise = (async () => {
      const [{ default: fontkit }, response] = await Promise.all([import('../text/fontkit.js'), fetch(`${base()}${file}`)]);
      if (!response.ok) throw new Error(`Couldn't load the font ${file} (HTTP ${response.status}).`);
      return fontkit.create(new Uint8Array(await response.arrayBuffer()));
    })();
    promise.catch(() => parsed.delete(file));
    parsed.set(file, promise);
  }
  return parsed.get(file);
}

/** What the exporter and text layout need: the catalog and the font loader. */
export async function textFonts() {
  return { catalog: await loadFonts(), getFont };
}
