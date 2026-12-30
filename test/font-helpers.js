// The editor's fonts, loaded from public/fonts (made by
// scripts/prepare-assets.mjs) for tests that run in Node.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fontkit from '../src/text/fontkit.js';
import { FontCatalog } from '../src/text/catalog.js';

const dir = fileURLToPath(new URL('../public/fonts/', import.meta.url));

export const fontsAvailable = existsSync(`${dir}fonts.json`);

const parsed = new Map();

export function getFont(file) {
  if (!parsed.has(file)) parsed.set(file, Promise.resolve(fontkit.create(readFileSync(`${dir}${file}`))));
  return parsed.get(file);
}

let catalog = null;

/** The fonts the editor uses: { catalog, getFont }. */
export function testFonts() {
  catalog ??= new FontCatalog(JSON.parse(readFileSync(`${dir}fonts.json`, 'utf8')));
  return { catalog, getFont };
}
