import { Encodings, Font as StandardFontMetrics } from '@pdf-lib/standard-fonts';
import bidiFactory from 'bidi-js';
import { justifiedSpacing } from '../text.js';
import { isIgnorable } from './catalog.js';

/**
 * Lays out text annotations the way the browser shows them, so the PDF can
 * draw exactly the same thing:
 * - each grapheme cluster is drawn by the first font in the style's stack
 *   that has it (see catalog.js), as CSS font fallback does;
 * - right-to-left text follows the Unicode bidirectional algorithm, with the
 *   base direction taken from the first strong character, like dir="auto";
 * - runs are shaped with fontkit (ligatures, Indic reordering, Arabic
 *   joining, mark positioning), with the same features the screen uses.
 *
 * All lengths are in em (font size 1).
 */

const bidi = bidiFactory();
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

/**
 * OpenType features turned off on screen (font-kerning: none,
 * font-variant-ligatures: none) and therefore also when shaping for the PDF.
 * Required features (Indic conjuncts, Arabic joining, marks) stay on.
 */
export const SHAPING_FEATURES = Object.freeze({ kern: false, liga: false, clig: false, calt: false, dlig: false, hlig: false });

const ZWSP = '\u200b';

export function normalizeText(text) {
  return text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
}

/** "ltr" or "rtl" from the first strong character, as dir="auto" does. */
export function baseDirection(text) {
  for (const ch of text) {
    const type = bidi.getBidiCharTypeName(ch);
    if (type === 'L') return 'ltr';
    if (type === 'R' || type === 'AL') return 'rtl';
  }
  return 'ltr';
}

// ---------- Standard fonts ----------

const standardMetrics = new Map();
function standardMetricsFor(name) {
  if (!standardMetrics.has(name)) standardMetrics.set(name, StandardFontMetrics.load(name));
  return standardMetrics.get(name);
}

function shapeStandard(face, text) {
  const metrics = standardMetricsFor(face.standard);
  return [...text].map((ch) => {
    const { code, name } = Encodings.WinAnsi.encodeUnicodeCodePoint(ch.codePointAt(0));
    const advance = (metrics.getWidthOfGlyph(name) ?? 0) / 1000;
    return { code, advance, defaultAdvance: advance, xOffset: 0, yOffset: 0, unicode: ch };
  });
}

// ---------- Embedded fonts ----------

/** Counts of code points, to match glyphs with the characters they came from. */
function countCodePoints(text) {
  const counts = new Map();
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    counts.set(cp, (counts.get(cp) ?? 0) + 1);
  }
  return counts;
}

const hasAll = (counts, cps) => {
  const need = new Map();
  for (const cp of cps) need.set(cp, (need.get(cp) ?? 0) + 1);
  return [...need].every(([cp, n]) => (counts.get(cp) ?? 0) >= n);
};

const take = (counts, cps) => {
  for (const cp of cps) {
    const n = counts.get(cp) ?? 0;
    if (n <= 1) counts.delete(cp);
    else counts.set(cp, n - 1);
  }
};

const onlyIgnorables = (counts) => [...counts.keys()].every(isIgnorable);

const isMarkLike = (ch) => /^[\p{Mn}\p{Me}\p{Cf}]$/u.test(ch);

/** Splits text into units: a character with the marks that follow it. */
function textUnits(text) {
  const units = [];
  for (const ch of text) {
    if (units.length && isMarkLike(ch)) units[units.length - 1] += ch;
    else units.push(ch);
  }
  return units;
}

/**
 * Splits a cluster's text over its glyphs in reading order, so that their
 * texts joined give the cluster's text. Text goes to glyphs that move the
 * pen first: PDF.js skips the width of glyphs whose text is a zero-width
 * space or only marks, which would put the rest of the line out of place
 * when the text is read back.
 * @param {string} text
 * @param {number[]} advances - per glyph, reading order
 */
function distribute(text, advances) {
  const count = advances.length;
  let carriers = advances.map((advance, i) => (advance > 0 ? i : -1)).filter((i) => i >= 0);
  if (carriers.length === 0) carriers = advances.map((_, i) => i);
  let units = textUnits(text);
  for (const alternative of [textUnits(text.normalize('NFD')), [...text.normalize('NFD')]]) {
    if (units.length >= carriers.length) break;
    if (alternative.length > units.length) units = alternative;
  }
  const out = new Array(count).fill(ZWSP);
  carriers.forEach((glyph, k) => {
    if (k < carriers.length - 1) out[glyph] = units[k] ?? ZWSP;
    else out[glyph] = units.slice(k).join('') || ZWSP;
  });
  return out;
}

/**
 * Decides the text each glyph stands for, so that copying or searching the
 * PDF gives the original words in the right order. Glyphs are grouped back
 * into the clusters they were shaped from; a glyph made from several
 * clusters (a ligature) takes them all. When shaping reordered a cluster's
 * glyphs (the Hindi vowel sign ि is drawn before its consonant), its text
 * is split over the glyphs in reading order instead.
 * @param {string[]} clusters - grapheme clusters, logical order
 * @param {Array<{ codePoints: number[], advance?: number }>} glyphs - reading
 *   order: as drawn for left-to-right runs, reversed for right-to-left ones
 * @param {boolean} rtl - readers reverse right-to-left text, so each
 *   glyph's text is stored reversed too
 * @returns {string[]} one string per glyph, reading order
 */
export function assignGlyphText(clusters, glyphs, rtl) {
  const groups = [];
  let next = 0;
  let current = null;
  const open = () => {
    current = { text: clusters[next] ?? '', glyphs: [], counts: countCodePoints(clusters[next] ?? '') };
    next += 1;
    groups.push(current);
  };
  open();
  glyphs.forEach((glyph, index) => {
    const cps = glyph.codePoints.filter((cp) => !isIgnorable(cp));
    if (cps.length && onlyIgnorables(current.counts) && current.glyphs.length && next < clusters.length) open();
    while (cps.length && !hasAll(current.counts, cps) && next < clusters.length) {
      current.text += clusters[next];
      for (const [cp, n] of countCodePoints(clusters[next])) current.counts.set(cp, (current.counts.get(cp) ?? 0) + n);
      next += 1;
    }
    take(current.counts, cps);
    current.glyphs.push(index);
  });
  // Clusters without glyphs of their own (rare) join the last group.
  while (next < clusters.length) {
    current.text += clusters[next];
    next += 1;
  }

  const reverse = (text) => [...text].reverse().join('');
  const out = new Array(glyphs.length).fill(ZWSP);
  for (const group of groups) {
    if (group.glyphs.length === 0) continue;
    const own = group.glyphs.map((i) => String.fromCodePoint(...glyphs[i].codePoints));
    const fits = own.join('') === group.text && own.every((t) => t && !textUnits(t).every((u) => isMarkLike([...u][0])));
    const texts = fits ? own : distribute(group.text, group.glyphs.map((i) => glyphs[i].advance ?? 1));
    group.glyphs.forEach((glyphIndex, k) => {
      out[glyphIndex] = rtl ? reverse(texts[k]) : texts[k];
    });
  }
  return out;
}

/**
 * fontkit caches one glyph object per glyph ID, along with the characters it
 * was first made from. Glyphs shared by several characters (the dotless
 * Arabic base used by both ف and ق) would then report the wrong ones, so
 * each glyph of a layout gets its own view of the cached glyph.
 */
function layoutWithOwnCodePoints(font, text, direction) {
  const shadowed = Object.prototype.hasOwnProperty.call(font, 'getGlyph');
  const getGlyph = font.getGlyph;
  font.getGlyph = function getGlyphView(id, codePoints) {
    const glyph = getGlyph.call(this, id, codePoints);
    return glyph && Object.create(glyph, { codePoints: { value: codePoints ? [...codePoints] : [], enumerable: true } });
  };
  try {
    // A copy: fontkit adds the features it applies to the object it's given.
    return font.layout(text, { ...SHAPING_FEATURES }, undefined, undefined, direction);
  } finally {
    if (shadowed) font.getGlyph = getGlyph;
    else delete font.getGlyph;
  }
}

/**
 * Glyphs without shaping, for the rare font whose shaping tables fontkit
 * can't read: each character in its own glyph, in order.
 */
function layoutUnshaped(font, text, direction) {
  const glyphs = [...text].map((ch) => {
    const glyph = font.glyphForCodePoint(ch.codePointAt(0));
    return Object.create(glyph, { codePoints: { value: [ch.codePointAt(0)], enumerable: true } });
  });
  if (direction === 'rtl') glyphs.reverse();
  return {
    glyphs,
    positions: glyphs.map((g) => ({ xAdvance: g.advanceWidth, yAdvance: 0, xOffset: 0, yOffset: 0 })),
  };
}

function shapeEmbedded(font, clusters, rtl) {
  const text = clusters.join('');
  let run;
  try {
    run = layoutWithOwnCodePoints(font, text, rtl ? 'rtl' : 'ltr');
  } catch (error) {
    console.warn(`Couldn't shape text in ${font.postscriptName}; drawing it unshaped.`, error);
    run = layoutUnshaped(font, text, rtl ? 'rtl' : 'ltr');
  }
  const scale = 1 / font.unitsPerEm;
  // fontkit returns glyphs in drawing order; right-to-left runs read the
  // other way.
  const drawn = run.glyphs.map((glyph, i) => ({ codePoints: glyph.codePoints, advance: run.positions[i].xAdvance }));
  const reading = rtl ? [...drawn].reverse() : drawn;
  const texts = assignGlyphText(clusters, reading, rtl);
  if (rtl) texts.reverse();
  return run.glyphs.map((glyph, i) => ({
    glyph,
    gid: glyph.id,
    advance: run.positions[i].xAdvance * scale,
    defaultAdvance: glyph.advanceWidth * scale,
    xOffset: run.positions[i].xOffset * scale,
    yOffset: run.positions[i].yOffset * scale,
    unicode: texts[i],
  }));
}

// ---------- Lines and runs ----------

/** Levels per UTF-16 index, with trailing whitespace at the base level (UAX #9 L1). */
function lineLevels(line, base) {
  const levels = bidi.getEmbeddingLevels(line, base).levels;
  const baseLevel = base === 'rtl' ? 1 : 0;
  for (let i = line.length - 1; i >= 0; i--) {
    const type = bidi.getBidiCharTypeName(line[i]);
    if (!['WS', 'S', 'B', 'LRI', 'RLI', 'FSI', 'PDI', 'BN'].includes(type)) break;
    levels[i] = baseLevel;
  }
  return levels;
}

/** Visual order of runs (UAX #9 L2), from their levels. */
function reorderRuns(runs) {
  if (runs.length < 2) return runs;
  const order = [...runs];
  const max = Math.max(...order.map((r) => r.level));
  const minOdd = Math.min(...order.map((r) => r.level).filter((l) => l % 2 === 1), Infinity);
  for (let level = max; level >= minOdd && level > 0; level--) {
    for (let i = 0; i < order.length; i++) {
      if (order[i].level < level) continue;
      let j = i;
      while (j + 1 < order.length && order[j + 1].level >= level) j += 1;
      order.splice(i, j - i + 1, ...order.slice(i, j + 1).reverse());
      i = j;
    }
  }
  return order;
}

const mirror = (text) => [...text].map((ch) => bidi.getMirroredCharacter(ch) ?? ch).join('');

/**
 * @typedef {object} TextLayout
 * @property {'ltr' | 'rtl'} direction
 * @property {number} replaced - clusters no font has, drawn as "?"
 * @property {Array<{ width: number, blank: boolean, runs: Run[] }>} lines
 *
 * @typedef {object} Run
 * @property {object} face - from the catalog
 * @property {boolean} rtl
 * @property {number} width
 * @property {Array<object>} glyphs - in drawing order
 */

/**
 * Lays out the text of an annotation.
 * @param {string} rawText
 * @param {string} fontName - standard font name of the annotation's style
 * @param {{ catalog: import('./catalog.js').FontCatalog, getFont: (file: string) => Promise<any> }} fonts
 * @returns {Promise<TextLayout>}
 */
export async function layoutText(rawText, fontName, { catalog, getFont }, { wordSpacing = 0 } = {}) {
  const text = normalizeText(rawText);
  const faces = catalog.stack(fontName);
  const direction = baseDirection(text);

  // Each line as clusters with the face that draws them.
  let replaced = 0;
  const lines = [[]];
  for (const { segment } of graphemes.segment(text)) {
    if (segment === '\n') {
      lines.push([]);
      continue;
    }
    const cps = [...segment].map((ch) => ch.codePointAt(0));
    let face = catalog.faceForCluster(faces, cps);
    let value = segment;
    if (!face) {
      replaced += 1;
      face = faces[0];
      value = '?';
    } else if (face.kind === 'standard') {
      value = [...segment].filter((ch) => !isIgnorable(ch.codePointAt(0))).join('');
      if (!value) continue;
    }
    lines.at(-1).push({ text: value, face });
  }

  const out = [];
  for (const clusters of lines) {
    const lineText = clusters.map((c) => c.text).join('');
    if (!lineText) {
      out.push({ width: 0, blank: true, runs: [] });
      continue;
    }
    const levels = lineLevels(lineText, direction);
    // Runs: neighbouring clusters with the same face and level.
    const runs = [];
    let offset = 0;
    for (const cluster of clusters) {
      const level = levels[offset];
      offset += cluster.text.length;
      const last = runs.at(-1);
      if (last && last.face === cluster.face && last.level === level) last.clusters.push(cluster.text);
      else runs.push({ face: cluster.face, level, clusters: [cluster.text] });
    }
    // Spaces between words of one script are drawn by that script's font,
    // as wide as the screen draws them (with the style's Latin font). The
    // line then stays in one font, which PDF readers read back as one line
    // rather than word by word.
    const spaceAdvance = shapeStandard(faces[0], ' ')[0].advance;
    const joined = [];
    for (const run of runs) {
      const spaces = joined.at(-1);
      const before = joined.at(-2);
      if (
        before && spaces && run.face.kind === 'embedded' && before.face === run.face &&
        spaces.face.kind === 'standard' && spaces.clusters.every((c) => /^[\u0020\u00a0]+$/.test(c)) &&
        before.level === run.level && spaces.level === run.level &&
        (await getFont(run.face.file)).hasGlyphForCodePoint(0x20)
      ) {
        before.clusters.push(...spaces.clusters, ...run.clusters);
        before.spaceAdvance = spaceAdvance;
        joined.pop();
        continue;
      }
      joined.push(run);
    }
    for (const run of joined) {
      run.rtl = run.level % 2 === 1;
      const clusterTexts = run.rtl ? run.clusters.map(mirror) : run.clusters;
      if (run.face.kind === 'standard') {
        const glyphs = shapeStandard(run.face, clusterTexts.join(''));
        run.glyphs = run.rtl ? glyphs.reverse() : glyphs;
      } else {
        run.glyphs = shapeEmbedded(await getFont(run.face.file), clusterTexts, run.rtl);
        if (run.spaceAdvance !== undefined) {
          for (const glyph of run.glyphs) {
            if (glyph.unicode === ' ' || glyph.unicode === '\u00a0') glyph.advance = run.spaceAdvance;
          }
        }
      }
      if (wordSpacing) {
        // Like CSS word-spacing: after every space and no-break space.
        for (const glyph of run.glyphs) if (glyph.unicode === ' ' || glyph.unicode === '\u00a0') glyph.advance += wordSpacing;
      }
      run.width = run.glyphs.reduce((n, g) => n + g.advance, 0);
      delete run.clusters;
      delete run.spaceAdvance;
    }
    const visual = reorderRuns(joined);
    out.push({
      width: visual.reduce((n, r) => n + r.width, 0),
      blank: !lineText.trim(),
      runs: visual,
    });
  }
  return { direction, replaced, lines: out };
}

/** Spaces before a line's last visible character: those justification widens. */
export function countSpaces(line) {
  const text = line.replace(/[\u0020\u00a0]+$/, '');
  return (text.match(/[\u0020\u00a0]/g) ?? []).length;
}

/**
 * Lays out a text annotation as both the screen and the PDF show it: in its
 * font, with its own word spacing (`wordSpacing`, em), or for justified
 * text (`fitWidth`, single lines only) the word spacing that makes it span
 * that width.
 * @returns {Promise<TextLayout & { wordSpacing: number }>}
 */
export async function layoutAnnotationText(annotation, fonts) {
  if (!annotation.fitWidth) {
    const wordSpacing = annotation.wordSpacing ?? 0;
    return { ...(await layoutText(annotation.text, annotation.font, fonts, { wordSpacing })), wordSpacing };
  }
  const natural = await layoutText(annotation.text, annotation.font, fonts);
  const lines = normalizeText(annotation.text).split('\n');
  if (lines.length !== 1 || natural.lines.length !== 1) return { ...natural, wordSpacing: 0 };
  const wordSpacing = justifiedSpacing(natural.lines[0].width, countSpaces(lines[0]), {
    fontSize: annotation.fontSize,
    scaleX: annotation.scaleX ?? 1,
    fitWidth: annotation.fitWidth,
  });
  if (!wordSpacing) return { ...natural, wordSpacing: 0 };
  return { ...(await layoutText(annotation.text, annotation.font, fonts, { wordSpacing })), wordSpacing };
}

/**
 * Ink extents of a single line of text, in em: how far it reaches above
 * and below the baseline, and where its first ink starts relative to its
 * origin. Used to size text read from images to the same height.
 * @param {(file: string) => Promise<any>} getFont - also loads the screen
 *   fonts that stand in for the standard fonts
 */
export async function inkExtents(text, fontName, fonts) {
  const layout = await layoutText(text.split('\n')[0], fontName, fonts);
  const [line] = layout.lines;
  let x = 0;
  let top = -Infinity;
  let bottom = Infinity;
  let left = Infinity;
  for (const run of line?.runs ?? []) {
    const font = await fonts.getFont(run.face.kind === 'standard' ? run.face.screenFile : run.face.file).catch(() => null);
    for (const g of run.glyphs) {
      const glyph = g.glyph ?? (font && run.face.kind === 'standard' ? font.glyphForCodePoint(g.unicode.codePointAt(0)) : null);
      if (glyph && font) {
        const box = glyph.bbox;
        const scale = 1 / font.unitsPerEm;
        if (box && box.maxX > box.minX) {
          top = Math.max(top, box.maxY * scale + g.yOffset);
          bottom = Math.min(bottom, box.minY * scale + g.yOffset);
          left = Math.min(left, x + g.xOffset + box.minX * scale);
        }
      }
      x += g.advance;
    }
  }
  if (!Number.isFinite(top)) return null;
  return { top, bottom, left, width: x };
}
