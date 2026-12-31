import { PDFDict, PDFName } from 'pdf-lib';
import { PdfString, formatNumber, formatTextArray, spliceContent } from './content-stream.js';
import { findOperation, glyphsInRegion, layoutPageText, regionCoverage } from './text-layout.js';

/**
 * Editing text that is already in a PDF happens in two halves:
 * - erasing: the original characters are removed from the page's content
 *   streams, so they are gone from the file, not just covered up;
 * - replacing: the new text is drawn as a text annotation, in the standard
 *   font closest to the original.
 * This module does the first half and describes the original text so the
 * second half can match it.
 */

const MIN_COVERAGE = 0.6;

/** Layouts of pages, so repeated questions about a page don't re-run it. */
const layouts = new WeakMap();

function layoutOf(pdfPage) {
  if (!layouts.has(pdfPage.node)) layouts.set(pdfPage.node, layoutPageText(pdfPage));
  return layouts.get(pdfPage.node);
}

/** Where images are drawn on an (original) page; see text-layout.js. */
export function imageDrawsOf(pdfPage) {
  return layoutOf(pdfPage).images;
}

// ---------- Looking at existing text ----------

/** The pdf-lib standard font that looks most like an existing font. */
export function closestStandardFont(font) {
  const name = (font?.baseFont ?? '').toLowerCase();
  const flags = font?.flags ?? 0;
  const mono = Boolean(flags & 1) || /courier|mono|consol|menlo|typewriter|code/.test(name);
  const serif =
    !mono &&
    !/sans|grotesk|gothic/.test(name) &&
    (Boolean(flags & 2) ||
      /times|serif|roman|georgia|garamond|minion|cambria|palatino|book|antiqua|baskerville|caslon|didot|bodoni|century|charter|libertin|^cmr|nimbusrom/.test(name));
  const bold = /bold|black|heavy|semibold|demi/.test(name) || (font?.fontWeight ?? 0) >= 600 || Boolean(flags & 0x40000);
  const italic = /italic|oblique/.test(name) || Boolean(flags & 0x40) || (font?.italicAngle ?? 0) !== 0;

  if (mono) return `Courier${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}`;
  if (serif) {
    if (bold && italic) return 'Times-BoldItalic';
    if (bold) return 'Times-Bold';
    if (italic) return 'Times-Italic';
    return 'Times-Roman';
  }
  return `Helvetica${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}`;
}

const toHex = (rgb) =>
  `#${rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`;

/** The value that occurs most often. */
function mostCommon(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * Checks whether the text in `region` can be edited, and describes it.
 * @param {import('pdf-lib').PDFPage} pdfPage - the original page
 * @param {import('./text-layout.js').TextRegion} region
 * @returns {{ editable: true, font: string, color: string, glyphWidth: number, spaceWidth: number, spaces: number }
 *   | { editable: false, reason: string }} widths in user space units
 */
export function inspectTextRegion(pdfPage, region) {
  const { glyphs, problems } = layoutOf(pdfPage);
  const found = glyphsInRegion(glyphs, region);
  if (found.length === 0) {
    const why = problems.length ? ' The page content couldn\'t be read completely.' : '';
    return { editable: false, reason: `This text uses a font or layout the editor can't change yet.${why}` };
  }
  if (found.some((g) => g.renderMode === 3 || g.renderMode === 7)) {
    return {
      editable: false,
      invisible: true,
      reason: 'This text is invisible, as in scanned pages, where the visible text is part of an image.',
    };
  }
  if (found.some((g) => g.renderMode >= 4)) {
    return { editable: false, reason: 'This text is used as a clipping shape, so it can\'t be changed.' };
  }
  if (regionCoverage(found, region) < MIN_COVERAGE) {
    return { editable: false, reason: 'Part of this text uses a font or layout the editor can\'t change yet.' };
  }

  const font = mostCommon(found.map((g) => g.font));
  const color = mostCommon(found.map((g) => (g.color ? toHex(g.color) : '#000000')));
  // How wide the original font draws these characters, without the extra
  // spacing between them: for drawing the new text as wide.
  const length = (g) => Math.hypot(g.advance[0], g.advance[1]);
  const glyphWidth = found.filter((g) => !g.space).reduce((n, g) => n + length(g), 0);
  const spaceWidth = found.filter((g) => g.space).reduce((n, g) => n + length(g), 0);
  return { editable: true, font: closestStandardFont(font), color, glyphWidth, spaceWidth, spaces: found.filter((g) => g.space).length };
}

// ---------- Erasing ----------

/**
 * Removes the characters inside `regions` from a page's content, keeping
 * every other character exactly where it was. Text inside form XObjects is
 * handled by giving this page its own edited copy of the form.
 * Modifies `pdfPage` (and adds objects to `doc`).
 * @param {import('pdf-lib').PDFDocument} doc - the document `pdfPage` belongs to
 * @param {import('pdf-lib').PDFPage} pdfPage
 * @param {import('./text-layout.js').TextRegion[]} regions
 * @returns {number} how many characters were removed
 */
export function eraseTextRegions(doc, pdfPage, regions) {
  return editPageContent(doc, pdfPage, { regions }).erased;
}

/**
 * Edits a page's existing content: removes the characters in `regions`, and
 * draws other image XObjects in place of some image draws (an image with
 * text taken out). Each image draw is named by its path (see
 * text-layout.js); the original image is no longer used by this page.
 * @param {{ regions?: object[], images?: Array<{ path: number[], ref: import('pdf-lib').PDFRef }> }} changes
 * @returns {{ erased: number, replacedImages: number }}
 */
export function editPageContent(doc, pdfPage, { regions = [], images = [] }) {
  if (regions.length === 0 && images.length === 0) return { erased: 0, replacedImages: 0 };
  const { glyphs, root } = layoutPageText(pdfPage);
  if (!root) return { erased: 0, replacedImages: 0 };

  const remove = new Set();
  for (const region of regions) {
    for (const glyph of glyphsInRegion(glyphs, region)) remove.add(glyph);
  }

  const edits = new Map(); // context -> content edits
  const addEdit = (context, edit) => {
    if (!edits.has(context)) edits.set(context, []);
    edits.get(context).push(edit);
  };

  let replacedImages = 0;
  for (const { path, ref } of images) {
    const found = findOperation(root, path);
    const operation = found?.context.operations[found.op];
    if (operation?.operator !== 'Do') continue;
    addEdit(found.context, { start: operation.start, end: operation.end, op: found.op, xobject: { ref } });
    replacedImages += 1;
  }

  // Group every glyph (kept or not) by stream and operation.
  const byOperation = new Map(); // context -> Map(op -> glyphs)
  for (const glyph of glyphs) {
    if (!byOperation.has(glyph.context)) byOperation.set(glyph.context, new Map());
    const ops = byOperation.get(glyph.context);
    if (!ops.has(glyph.op)) ops.set(glyph.op, []);
    ops.get(glyph.op).push(glyph);
  }

  for (const [context, ops] of byOperation) {
    for (const [op, opGlyphs] of ops) {
      if (!opGlyphs.some((g) => remove.has(g))) continue;
      const text = rewriteTextOperation(context.operations[op], opGlyphs, remove);
      if (text === null) continue;
      addEdit(context, { start: context.operations[op].start, end: context.operations[op].end, text });
    }
  }

  if (edits.size) writeContext(doc, pdfPage, root, edits);
  layouts.delete(pdfPage.node);
  return { erased: remove.size, replacedImages };
}

/**
 * The replacement for one text-showing operation: the same text without
 * the removed characters, each replaced by a TJ offset of the same width,
 * so whatever follows stays in place. Returns null if it can't be done.
 */
function rewriteTextOperation(operation, opGlyphs, remove) {
  const { operator, operands } = operation;
  const elements = operator === 'TJ' ? operands.at(-1) : [operands.at(-1)];
  if (!Array.isArray(elements)) return null;

  const out = [];
  const pushNumber = (n) => {
    if (typeof out.at(-1) === 'number') out[out.length - 1] += n;
    else out.push(n);
  };
  const pushBytes = (bytes) => {
    if (bytes.length === 0) return;
    if (out.at(-1) instanceof Uint8Array) {
      const joined = new Uint8Array(out.at(-1).length + bytes.length);
      joined.set(out.at(-1));
      joined.set(bytes, out.at(-1).length);
      out[out.length - 1] = joined;
    } else {
      out.push(bytes);
    }
  };

  for (let i = 0; i < elements.length; i++) {
    const element = elements[i];
    if (typeof element === 'number') {
      pushNumber(element);
      continue;
    }
    if (!(element instanceof PdfString)) continue;
    const glyphs = opGlyphs.filter((g) => g.element === i).sort((a, b) => a.start - b.start);
    // Bytes the layout didn't account for can't be rewritten safely.
    const covered = glyphs.reduce((n, g) => n + (g.end - g.start), 0);
    if (covered !== element.bytes.length) return null;
    for (const glyph of glyphs) {
      if (!remove.has(glyph)) {
        pushBytes(element.bytes.subarray(glyph.start, glyph.end));
        continue;
      }
      const scale = glyph.tfs * glyph.th;
      if (!scale) return null;
      // A TJ number n moves the text position by -n / 1000 × Tfs × Th.
      pushNumber((-glyph.tx * 1000) / scale);
    }
  }

  const kept = out.filter((e) => (typeof e === 'number' ? e !== 0 : e.length > 0));
  const show = showWithoutSpacingQuirk(kept, opGlyphs[0].tc, typeof elements[0] === 'number');
  if (operator === "'") return `T* ${show}`;
  if (operator === '"') {
    const [aw, ac] = operands.slice(-3, -1);
    return `${formatNumber(aw)} Tw ${formatNumber(ac)} Tc T* ${show}`;
  }
  return show;
}

/**
 * Writes TJ for the rewritten elements. PDF.js's text extraction (not its
 * rendering) adds the character spacing to an offset that starts a TJ
 * array, so text after an erased word would be reported Tc too far right.
 * Setting Tc to 0 for that offset gives the same rendering and correct
 * extraction. Arrays that started with an offset already are left as they
 * were, so their extraction doesn't change either.
 */
function showWithoutSpacingQuirk(elements, tc, startedWithNumber) {
  if (!tc || startedWithNumber || typeof elements[0] !== 'number') return `${formatTextArray(elements)} TJ`;
  const [offset, ...rest] = elements;
  const restore = rest.length ? ` ${formatNumber(tc)} Tc ${formatTextArray(rest)} TJ` : ` ${formatNumber(tc)} Tc`;
  return `0 Tc ${formatTextArray([offset])} TJ${restore}`;
}

// ---------- Writing streams back ----------

function needsRewrite(context, edits, memo = new Map()) {
  if (memo.has(context)) return memo.get(context);
  const result = edits.has(context) || context.children.some((child) => needsRewrite(child, edits, memo));
  memo.set(context, result);
  return result;
}

/** PDF names may contain #xx escapes; pdf-lib wants them decoded. */
const decodeName = (raw) => raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

/**
 * Whether a "Do" in `context`, or in a form it draws that shares its
 * resources, still uses the XObject `raw`, apart from `except` ops.
 */
function usesXObject(context, raw, except = new Set()) {
  const used = context.operations.some(
    (op, i) => op.operator === 'Do' && op.operands.at(-1)?.raw === raw && !except.has(i),
  );
  return used || context.children.some((child) => !child.ownResources && usesXObject(child, raw));
}

function uniqueName(dict, base) {
  let n = 1;
  while (dict?.has(PDFName.of(`${base}_e${n}`))) n += 1;
  return `${base}_e${n}`;
}

/** A shallow copy of `resources` with its XObject subdictionary copied too. */
function copyResources(doc, resources) {
  const copy = resources instanceof PDFDict ? resources.clone(doc.context) : doc.context.obj({});
  const xobjects = copy.lookup(PDFName.of('XObject'));
  copy.set(PDFName.of('XObject'), xobjects instanceof PDFDict ? xobjects.clone(doc.context) : doc.context.obj({}));
  return copy;
}

/**
 * Applies the edits of `context` and of the streams it calls. The page gets
 * new content; edited forms are copied under a new name, so other pages
 * that use the same form are unaffected.
 * @returns {import('pdf-lib').PDFRef | null} the new form, for nested streams
 */
function writeContext(doc, pdfPage, context, edits) {
  const own = [];
  // "Do" operations that should draw another XObject under a new name.
  const renames = [];
  for (const edit of edits.get(context) ?? []) {
    if (edit.xobject) renames.push(edit);
    else own.push(edit);
  }
  for (const child of context.children) {
    if (!needsRewrite(child, edits)) continue;
    const operation = context.operations[child.parentOp];
    renames.push({ start: operation.start, end: operation.end, op: child.parentOp, xobject: { ref: writeContext(doc, pdfPage, child, edits) } });
  }

  let resources = null; // copied only if a name has to be added
  if (renames.length) {
    resources = copyResources(doc, context.resources);
    const xobjects = resources.lookup(PDFName.of('XObject'), PDFDict);
    const renamed = new Set(renames.map((r) => r.op));
    for (const { start, end, op, xobject } of renames) {
      const raw = context.operations[op].operands.at(-1).raw;
      const newName = uniqueName(xobjects, raw.replace(/#/g, ''));
      xobjects.set(PDFName.of(newName), xobject.ref);
      own.push({ start, end, text: `/${newName} Do` });
      // The original is out of this copy of the resources once nothing
      // here draws it, so it leaves the file unless another page uses it.
      if (!usesXObject(context, raw, renamed)) xobjects.delete(PDFName.of(decodeName(raw)));
    }
  }

  const bytes = spliceContent(context.bytes, own);
  if (!context.parent) {
    const stream = doc.context.flateStream(bytes);
    pdfPage.node.set(PDFName.of('Contents'), doc.context.obj([doc.context.register(stream)]));
    if (resources) pdfPage.node.set(PDFName.of('Resources'), resources);
    return null;
  }

  const form = doc.context.flateStream(bytes);
  for (const [key, value] of context.form.dict.entries()) {
    if (['Length', 'Filter', 'DecodeParms', 'DL'].includes(key.decodeText())) continue;
    form.dict.set(key, value);
  }
  // Forms that inherited the page's resources get their own copy.
  if (resources || !context.ownResources) {
    form.dict.set(PDFName.of('Resources'), resources ?? context.resources ?? doc.context.obj({}));
  }
  return doc.context.register(form);
}
