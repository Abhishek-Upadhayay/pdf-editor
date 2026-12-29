import * as pdfjsLib from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;

// PDF.js fetches these from inside its worker, where relative URLs resolve
// against the worker script, so they must be absolute. They are served from
// the app's own origin (see scripts/copy-pdfjs-assets.mjs).
const assetBase = new URL(`${import.meta.env.BASE_URL}pdfjs/`, window.location.href).href;

export const PDFJS_DOCUMENT_OPTIONS = Object.freeze({
  cMapUrl: `${assetBase}cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${assetBase}standard_fonts/`,
  wasmUrl: `${assetBase}wasm/`,
  iccUrl: `${assetBase}iccs/`,
});

export { pdfjsLib };
