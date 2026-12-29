import { PDFDocument, StandardFonts } from 'pdf-lib';

let helveticaCharset = null;

/**
 * Code points that pdf-lib's standard Helvetica (WinAnsi encoding) can
 * write. Used to warn about characters that will be replaced on export.
 * @returns {Promise<Set<number>>}
 */
export function loadHelveticaCharset() {
  helveticaCharset ??= PDFDocument.create()
    .then((doc) => doc.embedFont(StandardFonts.Helvetica))
    .then((font) => new Set(font.getCharacterSet()));
  return helveticaCharset;
}
