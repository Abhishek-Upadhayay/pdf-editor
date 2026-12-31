import { PDFArray, PDFDict, PDFName, PDFNumber, PDFStream } from 'pdf-lib';
import { ContentStreamSyntaxError, PdfName, PdfString, parseContentStream } from './content-stream.js';
import { fontInfo, streamBytes } from './font-info.js';

/**
 * Finds where each character of a page's existing text is drawn, by
 * running the page's content streams the way a viewer does
 * (PDF 32000-1, 9.4): graphics state, text matrices, font widths and
 * spacing, and form XObjects.
 *
 * Every glyph remembers the operation and the bytes it came from, so
 * erase-text.js can remove exactly those characters later.
 */

const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);
const MAX_FORM_DEPTH = 12;

/** m1 × m2 in PDF's row-vector convention: apply m1, then m2. */
export function multiply(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

const isNumbers = (values, count) =>
  values.length >= count && values.slice(-count).every((v) => typeof v === 'number' && Number.isFinite(v));

/** PDF names may contain #xx escapes; pdf-lib wants them decoded. */
const pdfName = (raw) => PDFName.of(raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));

function lookupResource(resources, category, raw) {
  const group = resources?.lookup(PDFName.of(category));
  return group instanceof PDFDict ? group.lookup(pdfName(raw)) : undefined;
}

// ---------- Colors ----------

const DEVICE_COMPONENTS = { DeviceGray: 1, G: 1, DeviceRGB: 3, RGB: 3, DeviceCMYK: 4, CMYK: 4 };

/** Number of components (1, 3 or 4) of a color space, or 0 if not a plain one. */
function colorSpaceComponents(resources, operand) {
  if (!(operand instanceof PdfName)) return 0;
  if (DEVICE_COMPONENTS[operand.raw]) return DEVICE_COMPONENTS[operand.raw];
  const space = lookupResource(resources, 'ColorSpace', operand.raw);
  if (space instanceof PDFArray && space.lookup(0) instanceof PDFName) {
    const family = space.lookup(0).decodeText();
    if (family === 'ICCBased') {
      const profile = space.lookup(1);
      const n = profile instanceof PDFStream ? profile.dict.lookup(PDFName.of('N')) : null;
      return n instanceof PDFNumber && [1, 3, 4].includes(n.asNumber()) ? n.asNumber() : 0;
    }
    if (family === 'CalRGB') return 3;
    if (family === 'CalGray') return 1;
  }
  if (space instanceof PDFName) return DEVICE_COMPONENTS[space.decodeText()] ?? 0;
  return 0;
}

/** RGB (0–1) for color components, or null when the color space is unknown. */
export function toRgb(components, values) {
  if (!values || values.length < components) return null;
  if (components === 1) return [values[0], values[0], values[0]];
  if (components === 3) return values.slice(0, 3);
  if (components === 4) {
    const [c, m, y, k] = values;
    return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
  }
  return null;
}

// ---------- State ----------

function initialState(ctm) {
  return {
    ctm,
    charSpacing: 0,
    wordSpacing: 0,
    horizontalScale: 1,
    leading: 0,
    font: null,
    fontDict: null,
    fontSize: 0,
    renderMode: 0,
    rise: 0,
    fill: { components: 1, values: [0] },
    stroke: { components: 1, values: [0] },
  };
}

const copyState = (s) => ({ ...s, fill: { ...s.fill }, stroke: { ...s.stroke } });

/**
 * Lays out the text of a pdf-lib page, and notes where images are drawn.
 * @param {import('pdf-lib').PDFPage} pdfPage
 * @returns {{ glyphs: Glyph[], images: ImageDraw[], root: StreamContext | null, problems: string[] }}
 *
 * @typedef {object} ImageDraw - one image XObject drawn by a "Do"
 * @property {StreamContext} context
 * @property {number} op - operation index in `context.operations`
 * @property {number[]} path - op indices from the page content down to the "Do"
 * @property {number[]} ctm - maps the image's unit square to user space
 * @property {import('pdf-lib').PDFStream} stream - the image XObject
 * @property {number} width - in pixels
 * @property {number} height
 * @property {boolean} isMask - a stencil mask, painted in `fill`
 * @property {number[] | null} fill - RGB of the fill color, for masks
 *
 * @typedef {object} StreamContext - one content stream as run in one place
 * @property {Uint8Array} bytes
 * @property {Array} operations
 * @property {StreamContext | null} parent
 * @property {number} parentOp - index of the "Do" operation in the parent
 * @property {PDFStream | null} form - the form XObject, for nested streams
 * @property {PDFDict | undefined} resources
 * @property {StreamContext[]} children
 *
 * @typedef {object} Glyph
 * @property {StreamContext} context
 * @property {number} op - operation index in `context.operations`
 * @property {number} element - index of the string within a TJ array
 * @property {number} start - first byte of the character code in that string
 * @property {number} end
 * @property {[number, number]} origin - user space
 * @property {[number, number]} advance - the glyph's width, as a user-space vector
 * @property {number} size - font size in user space
 * @property {number} tx - horizontal displacement in text space, spacing included
 * @property {number} tfs - font size operand (Tf) in effect
 * @property {number} th - horizontal scaling (Tz / 100) in effect
 * @property {number} tc - character spacing (Tc) in effect
 * @property {object} font - from font-info.js
 * @property {number} renderMode
 * @property {number[] | null} color - RGB of the paint used for the glyph
 */
export function layoutPageText(pdfPage) {
  const problems = [];
  const glyphs = [];
  const images = [];

  let bytes;
  try {
    bytes = pageContentBytes(pdfPage);
  } catch (error) {
    return { glyphs, images, root: null, problems: [`Page content can't be read: ${error.message}`] };
  }

  const root = makeContext(bytes, null, -1, null, pdfPage.node.Resources(), problems);
  if (!root) return { glyphs, images, root: null, problems };
  run(root, initialState(IDENTITY), { glyphs, images }, problems, new Set());
  return { glyphs, images, root, problems };
}

/** Op indices from the page content down to `op` in `context`. */
export function operationPath(context, op) {
  const path = [op];
  for (let c = context; c.parent; c = c.parent) path.unshift(c.parentOp);
  return path;
}

/** The stream context and operation a path points to, or null. */
export function findOperation(root, path) {
  let context = root;
  for (const op of path.slice(0, -1)) {
    context = context?.children.find((child) => child.parentOp === op);
  }
  const op = path.at(-1);
  return context && context.operations[op] ? { context, op } : null;
}

function pageContentBytes(pdfPage) {
  const contents = pdfPage.node.Contents();
  if (!contents) return new Uint8Array();
  const streams = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const stream = contents.lookup(i);
      if (stream instanceof PDFStream) streams.push(streamBytes(stream));
    }
  } else if (contents instanceof PDFStream) {
    streams.push(streamBytes(contents));
  }
  // Operations may continue from one stream into the next.
  const total = streams.reduce((n, s) => n + s.length + 1, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const s of streams) {
    out.set(s, offset);
    out[offset + s.length] = 0x0a;
    offset += s.length + 1;
  }
  return out;
}

function makeContext(bytes, parent, parentOp, form, resources, problems) {
  try {
    const operations = parseContentStream(bytes);
    return { bytes, operations, parent, parentOp, form, resources, children: [] };
  } catch (error) {
    if (!(error instanceof ContentStreamSyntaxError)) throw error;
    problems.push(error.message);
    return null;
  }
}

function run(context, startState, found, problems, activeForms) {
  const { glyphs, images } = found;
  let gs = startState;
  const stack = [];
  let tm = null;
  let tlm = null;
  let tmKnown = false; // false after text in a font whose widths are unknown

  const nextLine = (tx, ty) => {
    if (!tlm) return;
    tlm = multiply([1, 0, 0, 1, tx, ty], tlm);
    tm = tlm;
    tmKnown = true;
  };

  const show = (op, element, string) => {
    const font = gs.font;
    if (!tm || !font?.supported || !tmKnown) {
      tmKnown = false; // later glyphs' positions are unknown until the next line
      return;
    }
    const { fontSize: tfs, horizontalScale: th, charSpacing: tc, wordSpacing: tw, rise } = gs;
    const color = toRgb(...(gs.renderMode === 1 ? [gs.stroke.components, gs.stroke.values] : [gs.fill.components, gs.fill.values]));
    for (const { code, start, end } of font.split(string.bytes)) {
      const length = end - start;
      const w0 = font.width(code, length) * font.scale;
      const tx = (w0 * tfs + tc + (font.isWordSpace(code, length) ? tw : 0)) * th;
      const trm = multiply([tfs * th, 0, 0, tfs, 0, rise], multiply(tm, gs.ctm));
      glyphs.push({
        context,
        op,
        element,
        start,
        end,
        origin: [trm[4], trm[5]],
        advance: [w0 * trm[0], w0 * trm[1]],
        size: Math.hypot(trm[2], trm[3]),
        tx,
        tfs,
        th,
        tc,
        font,
        renderMode: gs.renderMode,
        color,
        space: font.isWordSpace(code, length),
      });
      tm = multiply([1, 0, 0, 1, tx, 0], tm);
    }
  };

  const ops = context.operations;
  for (let index = 0; index < ops.length; index++) {
    const { operator, operands } = ops[index];
    switch (operator) {
      case 'q':
        stack.push(copyState(gs));
        break;
      case 'Q':
        if (stack.length) gs = stack.pop();
        break;
      case 'cm':
        if (isNumbers(operands, 6)) gs.ctm = multiply(operands.slice(-6), gs.ctm);
        break;
      case 'BT':
        tm = IDENTITY;
        tlm = IDENTITY;
        tmKnown = true;
        break;
      case 'ET':
        tm = null;
        tlm = null;
        break;
      case 'Td':
        if (isNumbers(operands, 2)) nextLine(operands.at(-2), operands.at(-1));
        break;
      case 'TD':
        if (isNumbers(operands, 2)) {
          gs.leading = -operands.at(-1);
          nextLine(operands.at(-2), operands.at(-1));
        }
        break;
      case 'Tm':
        if (isNumbers(operands, 6) && tm) {
          tlm = operands.slice(-6);
          tm = tlm;
          tmKnown = true;
        }
        break;
      case 'T*':
        nextLine(0, -gs.leading);
        break;
      case 'Tc':
        if (isNumbers(operands, 1)) gs.charSpacing = operands.at(-1);
        break;
      case 'Tw':
        if (isNumbers(operands, 1)) gs.wordSpacing = operands.at(-1);
        break;
      case 'Tz':
        if (isNumbers(operands, 1)) gs.horizontalScale = operands.at(-1) / 100;
        break;
      case 'TL':
        if (isNumbers(operands, 1)) gs.leading = operands.at(-1);
        break;
      case 'Ts':
        if (isNumbers(operands, 1)) gs.rise = operands.at(-1);
        break;
      case 'Tr':
        if (isNumbers(operands, 1)) gs.renderMode = operands.at(-1);
        break;
      case 'Tf':
        if (operands.length >= 2 && operands.at(-2) instanceof PdfName && typeof operands.at(-1) === 'number') {
          const dict = lookupResource(context.resources, 'Font', operands.at(-2).raw);
          gs.fontDict = dict instanceof PDFDict ? dict : null;
          gs.font = fontInfo(gs.fontDict);
          gs.fontSize = operands.at(-1);
        }
        break;
      case 'gs': {
        const state = operands[0] instanceof PdfName ? lookupResource(context.resources, 'ExtGState', operands[0].raw) : null;
        const fontEntry = state instanceof PDFDict ? state.lookup(PDFName.of('Font')) : null;
        if (fontEntry instanceof PDFArray && fontEntry.size() === 2) {
          const dict = fontEntry.lookup(0);
          const size = fontEntry.lookup(1);
          if (dict instanceof PDFDict && size instanceof PDFNumber) {
            gs.fontDict = dict;
            gs.font = fontInfo(dict);
            gs.fontSize = size.asNumber();
          }
        }
        break;
      }
      case 'Tj':
        if (operands.at(-1) instanceof PdfString) show(index, 0, operands.at(-1));
        break;
      case "'":
        nextLine(0, -gs.leading);
        if (operands.at(-1) instanceof PdfString) show(index, 0, operands.at(-1));
        break;
      case '"':
        if (operands.length >= 3 && isNumbers(operands.slice(0, -1), 2)) {
          gs.wordSpacing = operands.at(-3);
          gs.charSpacing = operands.at(-2);
        }
        nextLine(0, -gs.leading);
        if (operands.at(-1) instanceof PdfString) show(index, 0, operands.at(-1));
        break;
      case 'TJ': {
        const array = operands.at(-1);
        if (!Array.isArray(array)) break;
        array.forEach((element, i) => {
          if (element instanceof PdfString) {
            show(index, i, element);
          } else if (typeof element === 'number' && tm && tmKnown) {
            tm = multiply([1, 0, 0, 1, -(element / 1000) * gs.fontSize * gs.horizontalScale, 0], tm);
          }
        });
        break;
      }
      case 'g':
      case 'G':
      case 'rg':
      case 'RG':
      case 'k':
      case 'K': {
        const components = { g: 1, rg: 3, k: 4 }[operator.toLowerCase()];
        if (isNumbers(operands, components)) {
          const paint = { components, values: operands.slice(-components) };
          if (operator === operator.toLowerCase()) gs.fill = paint;
          else gs.stroke = paint;
        }
        break;
      }
      case 'cs':
      case 'CS': {
        const components = colorSpaceComponents(context.resources, operands.at(-1));
        // Every color space starts out black (or its own initial value).
        const paint = { components, values: components === 4 ? [0, 0, 0, 1] : components === 3 ? [0, 0, 0] : [0] };
        if (operator === 'cs') gs.fill = paint;
        else gs.stroke = paint;
        break;
      }
      case 'sc':
      case 'scn':
      case 'SC':
      case 'SCN': {
        const target = operator === operator.toLowerCase() ? 'fill' : 'stroke';
        const values = operands.filter((v) => typeof v === 'number');
        gs[target] = { components: gs[target].components, values };
        break;
      }
      case 'Do': {
        if (!(operands.at(-1) instanceof PdfName)) break;
        const xobject = lookupResource(context.resources, 'XObject', operands.at(-1).raw);
        if (!(xobject instanceof PDFStream)) break;
        const subtype = xobject.dict.lookup(PDFName.of('Subtype'));
        if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
          const size = (key) => xobject.dict.lookup(PDFName.of(key));
          const width = size('Width');
          const height = size('Height');
          const mask = xobject.dict.lookup(PDFName.of('ImageMask'));
          images.push({
            context,
            op: index,
            path: operationPath(context, index),
            ctm: gs.ctm,
            stream: xobject,
            width: width instanceof PDFNumber ? width.asNumber() : 0,
            height: height instanceof PDFNumber ? height.asNumber() : 0,
            isMask: mask?.asBoolean?.() === true,
            fill: toRgb(gs.fill.components, gs.fill.values),
          });
          break;
        }
        if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Form') break;
        if (activeForms.has(xobject) || activeForms.size >= MAX_FORM_DEPTH) {
          problems.push('Form XObjects nest too deeply.');
          break;
        }
        let formBytes;
        try {
          formBytes = streamBytes(xobject);
        } catch (error) {
          problems.push(`Form can't be read: ${error.message}`);
          break;
        }
        const own = xobject.dict.lookup(PDFName.of('Resources'));
        const child = makeContext(formBytes, context, index, xobject, own instanceof PDFDict ? own : context.resources, problems);
        if (!child) break;
        child.ownResources = own instanceof PDFDict;
        context.children.push(child);
        const matrixArray = xobject.dict.lookup(PDFName.of('Matrix'));
        const matrix = matrixArray instanceof PDFArray && matrixArray.size() === 6
          ? Array.from({ length: 6 }, (_, i) => matrixArray.lookup(i)?.asNumber?.() ?? IDENTITY[i])
          : IDENTITY;
        const childState = copyState(gs);
        childState.ctm = multiply(matrix, gs.ctm);
        activeForms.add(xobject);
        run(child, childState, found, problems, activeForms);
        activeForms.delete(xobject);
        break;
      }
      default:
        break;
    }
  }
}

// ---------- Finding text in a region ----------

/**
 * A stretch of one line of text, in user space: where it starts, which way
 * it reads, which way is up, how long and how large it is. Made from a
 * PDF.js text item, so it describes the text the user clicked.
 * @typedef {{ origin: [number, number], direction: [number, number], up: [number, number], length: number, size: number }} TextRegion
 */

/** The region a PDF.js text content item covers. */
export function regionFromTextItem(item) {
  const [a, b, c, d, e, f] = item.transform;
  const scaleX = Math.hypot(a, b) || 1;
  const size = Math.hypot(c, d) || scaleX;
  return {
    origin: [e, f],
    direction: [a / scaleX, b / scaleX],
    up: size ? [c / size, d / size] : [-b / scaleX, a / scaleX],
    length: item.width,
    size,
  };
}

const dot = (p, q) => p[0] * q[0] + p[1] * q[1];

/** The glyphs of `glyphs` that make up the text in `region`. */
export function glyphsInRegion(glyphs, region) {
  const { origin, direction, up, length, size } = region;
  return glyphs.filter((glyph) => {
    const relative = [glyph.origin[0] - origin[0], glyph.origin[1] - origin[1]];
    if (Math.abs(dot(relative, up)) > 0.35 * size) return false; // another line
    const ratio = glyph.size / size;
    if (glyph.font.kind !== 'type3' && (ratio < 0.6 || ratio > 1.6)) return false;
    const width = dot(glyph.advance, direction);
    const advanceLength = Math.hypot(...glyph.advance);
    if (advanceLength > 1e-6 && width / advanceLength < 0.95) return false; // reads another way
    const middle = dot(relative, direction) + width / 2;
    return middle >= -0.05 * size && middle <= length + 0.05 * size;
  });
}

/**
 * How much of the region the glyphs cover, from 0 to 1. Low coverage means
 * some of the text is drawn in a way this code can't follow.
 */
export function regionCoverage(glyphs, region) {
  if (!region.length) return glyphs.length ? 1 : 0;
  const spans = glyphs
    .map((g) => {
      const start = dot([g.origin[0] - region.origin[0], g.origin[1] - region.origin[1]], region.direction);
      return [start, start + dot(g.advance, region.direction)];
    })
    .sort((a, b) => a[0] - b[0]);
  let covered = 0;
  let reach = 0;
  for (const [s, e] of spans) {
    const from = Math.max(s, reach, 0);
    const to = Math.min(e, region.length);
    if (to > from) covered += to - from;
    reach = Math.max(reach, e);
  }
  return covered / region.length;
}
