import { PDFDict, PDFName } from 'pdf-lib';
import { PdfString, formatNumber, formatTextArray, spliceContent } from './content-stream.js';
import { glyphsInRegion, layoutPageText, regionCoverage } from './text-layout.js';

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
 * @returns {{ editable: true, font: string, color: string } | { editable: false, reason: string }}
 */
export function inspectTextRegion(pdfPage, region) {
  const { glyphs, problems } = layoutOf(pdfPage);
  const found = glyphsInRegion(glyphs, region);
  if (found.length === 0) {
    const why = problems.length ? ' The page content couldn\'t be read completely.' : '';
    return { editable: false, reason: `This text uses a font or layout the editor can't change yet.${why}` };
  }
  if (found.some((g) => g.renderMode === 3 || g.renderMode === 7)) {
    return { editable: false, reason: 'This text is invisible, as in scanned pages, where the visible text is part of an image.' };
  }
  if (found.some((g) => g.renderMode >= 4)) {
    return { editable: false, reason: 'This text is used as a clipping shape, so it can\'t be changed.' };
  }
  if (regionCoverage(found, region) < MIN_COVERAGE) {
    return { editable: false, reason: 'Part of this text uses a font or layout the editor can\'t change yet.' };
  }

  const font = mostCommon(found.map((g) => g.font));
  const color = mostCommon(found.map((g) => (g.color ? toHex(g.color) : '#000000')));
  return { editable: true, font: closestStandardFont(font), color };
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
  if (regions.length === 0) return 0;
  const { glyphs, root } = layoutPageText(pdfPage);
  if (!root) return 0;

  const remove = new Set();
  for (const region of regions) {
    for (const glyph of glyphsInRegion(glyphs, region)) remove.add(glyph);
  }
  if (remove.size === 0) return 0;

  // Group every glyph (kept or not) by stream and operation.
  const byOperation = new Map(); // context -> Map(op -> glyphs)
  for (const glyph of glyphs) {
    if (!byOperation.has(glyph.context)) byOperation.set(glyph.context, new Map());
    const ops = byOperation.get(glyph.context);
    if (!ops.has(glyph.op)) ops.set(glyph.op, []);
    ops.get(glyph.op).push(glyph);
  }

  const edits = new Map(); // context -> content edits
  for (const [context, ops] of byOperation) {
    for (const [op, opGlyphs] of ops) {
      if (!opGlyphs.some((g) => remove.has(g))) continue;
      const text = rewriteTextOperation(context.operations[op], opGlyphs, remove);
      if (text === null) continue;
      if (!edits.has(context)) edits.set(context, []);
      edits.get(context).push({ start: context.operations[op].start, end: context.operations[op].end, text });
    }
  }

  writeContext(doc, pdfPage, root, edits);
  layouts.delete(pdfPage.node);
  return remove.size;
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
  const own = [...(edits.get(context) ?? [])];
  let resources = null; // copied lazily, only if a nested form changes

  for (const child of context.children) {
    if (!needsRewrite(child, edits)) continue;
    const formRef = writeContext(doc, pdfPage, child, edits);
    resources ??= copyResources(doc, context.resources);
    const xobjects = resources.lookup(PDFName.of('XObject'), PDFDict);
    const operation = context.operations[child.parentOp];
    const base = operation.operands.at(-1).raw.replace(/#/g, '');
    const newName = uniqueName(xobjects, base);
    xobjects.set(PDFName.of(newName), formRef);
    own.push({ start: operation.start, end: operation.end, text: `/${newName} Do` });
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
