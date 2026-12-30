import { PDFHexString, PDFString } from 'pdf-lib';

/**
 * Embeds a TrueType font as a subset, for text in any script.
 *
 * Written by hand rather than with pdf-lib's embedFont(), because a glyph
 * here can stand for different text in different places: the same
 * consonant glyph is "क" on its own and "कि" when it carries a vowel sign
 * drawn before it. Each (glyph, text) pair gets its own character ID, all
 * pointing at the same glyph through CIDToGIDMap, so ToUnicode can give
 * each the right text.
 */

const toUtf16Hex = (text) => {
  let out = '';
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).padStart(4, '0');
  return out.toUpperCase();
};

const hex4 = (n) => n.toString(16).padStart(4, '0').toUpperCase();

let tagCounter = 0;
/** Six capital letters marking a font subset (PDF 32000-1, 9.6.4). */
function subsetTag() {
  tagCounter += 1;
  let n = tagCounter;
  let tag = '';
  for (let i = 0; i < 6; i++) {
    tag = String.fromCharCode(65 + (n % 26)) + tag;
    n = Math.floor(n / 26);
  }
  return tag;
}

function encodeSubset(subset) {
  return new Promise((resolve, reject) => {
    const parts = [];
    const stream = subset.encodeStream();
    stream.on('data', (chunk) => parts.push(chunk));
    stream.on('end', () => {
      const total = parts.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
      }
      resolve(out);
    });
    stream.on('error', reject);
  });
}

export class EmbeddedFont {
  /**
   * @param {import('pdf-lib').PDFDocument} doc
   * @param {any} font - a fontkit TrueType font
   */
  constructor(doc, font) {
    this.doc = doc;
    this.font = font;
    this.subset = font.createSubset();
    this.ref = doc.context.nextRef();
    this.baseName = `${subsetTag()}+${(font.postscriptName || 'Font').replace(/[^A-Za-z0-9-]/g, '')}`;
    this.scale = 1000 / font.unitsPerEm;
    /** Font descriptor flags; set by the caller (symbolic by default). */
    this.flags = 4;
    /** cid -> { gid in subset, width, text } ; cid 0 is .notdef */
    this.entries = [{ gid: 0, width: 0, text: '' }];
    this.cids = new Map();
  }

  /** The character ID that draws `glyph` and stands for `text`. */
  cid(glyph, text) {
    const key = `${glyph.id}\u0000${text}`;
    let cid = this.cids.get(key);
    if (cid === undefined) {
      cid = this.entries.length;
      if (cid > 0xffff) throw new Error('Too many different characters for one font.');
      const gid = this.subset.includeGlyph(glyph.id);
      this.entries.push({ gid, width: glyph.advanceWidth * this.scale, text });
      this.cids.set(key, cid);
    }
    return cid;
  }

  /** A hex string showing these character IDs. */
  static show(cids) {
    return PDFHexString.of(cids.map(hex4).join(''));
  }

  /** Writes the font objects. Call once, after all text is drawn. */
  async finish() {
    const { context } = this.doc;
    const { font } = this;
    const bytes = await encodeSubset(this.subset);
    const fontFile = context.register(context.flateStream(bytes, { Length1: bytes.length }));

    const s = this.scale;
    const bbox = font.bbox;
    const descriptor = context.register(context.obj({
      Type: 'FontDescriptor',
      FontName: this.baseName,
      Flags: this.flags,
      FontWeight: font['OS/2']?.usWeightClass ?? 400,
      FontBBox: [bbox.minX * s, bbox.minY * s, bbox.maxX * s, bbox.maxY * s].map(Math.round),
      ItalicAngle: font.italicAngle ?? 0,
      Ascent: Math.round(font.ascent * s),
      Descent: Math.round(font.descent * s),
      CapHeight: Math.round((font.capHeight || font.ascent) * s),
      XHeight: Math.round((font.xHeight || 0) * s),
      StemV: 80,
      FontFile2: fontFile,
    }));

    // W: runs of consecutive CIDs, [first [w1 w2 …]].
    const widths = [];
    for (let cid = 1; cid < this.entries.length; cid++) {
      if ((cid - 1) % 500 === 0) widths.push(cid, []);
      widths.at(-1).push(Math.round(this.entries[cid].width * 1000) / 1000);
    }
    const cidToGid = new Uint8Array(this.entries.length * 2);
    this.entries.forEach(({ gid }, cid) => {
      cidToGid[cid * 2] = gid >> 8;
      cidToGid[cid * 2 + 1] = gid & 0xff;
    });

    const cidFont = context.register(context.obj({
      Type: 'Font',
      Subtype: 'CIDFontType2',
      BaseFont: this.baseName,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      FontDescriptor: descriptor,
      DW: 0,
      W: widths,
      CIDToGIDMap: context.register(context.flateStream(cidToGid)),
    }));

    const lines = [];
    const mapped = this.entries.map((e, cid) => [cid, e.text]).filter(([cid, text]) => cid > 0 && text);
    for (let i = 0; i < mapped.length; i += 100) {
      const chunk = mapped.slice(i, i + 100);
      lines.push(`${chunk.length} beginbfchar`);
      for (const [cid, text] of chunk) lines.push(`<${hex4(cid)}> <${toUtf16Hex(text)}>`);
      lines.push('endbfchar');
    }
    const cmap = [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /Adobe-Identity-UCS def',
      '/CMapType 2 def',
      '1 begincodespacerange',
      '<0000> <FFFF>',
      'endcodespacerange',
      ...lines,
      'endcmap',
      'CMapName currentdict /CMap defineresource pop',
      'end',
      'end',
    ].join('\n');

    context.assign(this.ref, context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: this.baseName,
      Encoding: 'Identity-H',
      DescendantFonts: [cidFont],
      ToUnicode: context.register(context.flateStream(cmap)),
    }));
  }
}

