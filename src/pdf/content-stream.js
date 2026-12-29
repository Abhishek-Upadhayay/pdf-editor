/**
 * Reads PDF content streams (PDF 32000-1, 7.8.2), the operators that draw a
 * page. Every operation keeps the byte range it came from, so a stream can
 * be rewritten by replacing only the operations that change and copying all
 * other bytes as they were.
 */

const isWhitespace = (b) => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09 || b === 0x0c || b === 0x00;
const isDelimiter = (b) =>
  b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b ||
  b === 0x5d || b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25;
const isRegular = (b) => !isWhitespace(b) && !isDelimiter(b);
const isDigit = (b) => b >= 0x30 && b <= 0x39;

export class ContentStreamSyntaxError extends Error {
  constructor(message, offset) {
    super(`${message} (byte ${offset})`);
    this.name = 'ContentStreamSyntaxError';
    this.offset = offset;
  }
}

/** A name such as /F1. `raw` is the name as written, without the slash. */
export class PdfName {
  constructor(raw) {
    this.raw = raw;
  }
}

/** A literal "(...)" or hex "<...>" string, as bytes. */
export class PdfString {
  constructor(bytes, hex) {
    this.bytes = bytes;
    this.hex = hex;
  }
}

const latin1 = (bytes, start, end) => {
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
};

class Lexer {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }

  skipWhitespaceAndComments() {
    const { bytes } = this;
    while (this.pos < bytes.length) {
      const b = bytes[this.pos];
      if (isWhitespace(b)) {
        this.pos += 1;
      } else if (b === 0x25) {
        while (this.pos < bytes.length && bytes[this.pos] !== 0x0a && bytes[this.pos] !== 0x0d) this.pos += 1;
      } else {
        break;
      }
    }
  }

  /** @returns {{ type: string, value?: any, start: number, end: number } | null} */
  next() {
    this.skipWhitespaceAndComments();
    const { bytes } = this;
    if (this.pos >= bytes.length) return null;
    const start = this.pos;
    const b = bytes[start];

    if (b === 0x28) return { type: 'value', value: this.readLiteralString(), start, end: this.pos };
    if (b === 0x3c) {
      if (bytes[start + 1] === 0x3c) {
        this.pos += 2;
        return { type: 'dictStart', start, end: this.pos };
      }
      return { type: 'value', value: this.readHexString(), start, end: this.pos };
    }
    if (b === 0x3e) {
      this.pos += bytes[start + 1] === 0x3e ? 2 : 1;
      return { type: 'dictEnd', start, end: this.pos };
    }
    if (b === 0x5b) {
      this.pos += 1;
      return { type: 'arrayStart', start, end: this.pos };
    }
    if (b === 0x5d) {
      this.pos += 1;
      return { type: 'arrayEnd', start, end: this.pos };
    }
    if (b === 0x2f) {
      this.pos += 1;
      while (this.pos < bytes.length && isRegular(bytes[this.pos])) this.pos += 1;
      return { type: 'value', value: new PdfName(latin1(bytes, start + 1, this.pos)), start, end: this.pos };
    }
    if (b === 0x7b || b === 0x7d || b === 0x29) {
      // Braces only belong in PostScript functions; a stray ")" is junk.
      this.pos += 1;
      return { type: 'junk', start, end: this.pos };
    }
    if (isDigit(b) || b === 0x2b || b === 0x2d || b === 0x2e) {
      return { type: 'value', value: this.readNumber(), start, end: this.pos };
    }
    while (this.pos < bytes.length && isRegular(bytes[this.pos])) this.pos += 1;
    return { type: 'keyword', value: latin1(bytes, start, this.pos), start, end: this.pos };
  }

  /** Numbers as PDF.js reads them: a sign, digits and one decimal point. */
  readNumber() {
    const { bytes } = this;
    let sign = 1;
    while (bytes[this.pos] === 0x2b || bytes[this.pos] === 0x2d) {
      if (bytes[this.pos] === 0x2d) sign = -sign;
      this.pos += 1;
    }
    const start = this.pos;
    let seenDot = false;
    while (this.pos < bytes.length) {
      const c = bytes[this.pos];
      if (isDigit(c)) {
        this.pos += 1;
      } else if (c === 0x2e && !seenDot) {
        seenDot = true;
        this.pos += 1;
      } else {
        break;
      }
    }
    const text = latin1(bytes, start, this.pos);
    const value = text === '' || text === '.' ? 0 : Number(text);
    return sign * value;
  }

  readLiteralString() {
    const { bytes } = this;
    const start = this.pos;
    this.pos += 1; // "("
    const out = [];
    let depth = 1;
    while (this.pos < bytes.length) {
      const c = bytes[this.pos++];
      if (c === 0x28) {
        depth += 1;
        out.push(c);
      } else if (c === 0x29) {
        depth -= 1;
        if (depth === 0) return new PdfString(Uint8Array.from(out), false);
        out.push(c);
      } else if (c === 0x5c) {
        const e = bytes[this.pos++];
        if (e === 0x6e) out.push(0x0a);
        else if (e === 0x72) out.push(0x0d);
        else if (e === 0x74) out.push(0x09);
        else if (e === 0x62) out.push(0x08);
        else if (e === 0x66) out.push(0x0c);
        else if (e >= 0x30 && e <= 0x37) {
          let value = e - 0x30;
          for (let i = 0; i < 2 && bytes[this.pos] >= 0x30 && bytes[this.pos] <= 0x37; i++) {
            value = value * 8 + (bytes[this.pos++] - 0x30);
          }
          out.push(value & 0xff);
        } else if (e === 0x0d) {
          if (bytes[this.pos] === 0x0a) this.pos += 1; // escaped line break: nothing
        } else if (e === 0x0a) {
          // escaped line break: nothing
        } else if (e !== undefined) {
          out.push(e); // \( \) \\ and unknown escapes
        }
      } else if (c === 0x0d) {
        out.push(0x0a);
        if (bytes[this.pos] === 0x0a) this.pos += 1;
      } else {
        out.push(c);
      }
    }
    throw new ContentStreamSyntaxError('Unterminated string', start);
  }

  readHexString() {
    const { bytes } = this;
    const start = this.pos;
    this.pos += 1; // "<"
    const out = [];
    let high = -1;
    while (this.pos < bytes.length) {
      const c = bytes[this.pos++];
      if (c === 0x3e) {
        if (high !== -1) out.push(high << 4);
        return new PdfString(Uint8Array.from(out), true);
      }
      let digit = -1;
      if (c >= 0x30 && c <= 0x39) digit = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) digit = c - 0x37;
      else if (c >= 0x61 && c <= 0x66) digit = c - 0x57;
      if (digit === -1) continue; // whitespace and junk are ignored
      if (high === -1) {
        high = digit;
      } else {
        out.push((high << 4) | digit);
        high = -1;
      }
    }
    throw new ContentStreamSyntaxError('Unterminated hex string', start);
  }
}

/** Reads one operand. Arrays and dictionaries can nest. */
function readValue(lexer, token) {
  if (token.type === 'value') return token.value;
  if (token.type === 'keyword') {
    if (token.value === 'true') return true;
    if (token.value === 'false') return false;
    if (token.value === 'null') return null;
    throw new ContentStreamSyntaxError(`Unexpected operator ${token.value}`, token.start);
  }
  if (token.type === 'arrayStart') {
    const array = [];
    for (;;) {
      const next = lexer.next();
      if (!next) throw new ContentStreamSyntaxError('Unterminated array', token.start);
      if (next.type === 'arrayEnd') return array;
      if (next.type === 'junk') continue;
      array.push(readValue(lexer, next));
    }
  }
  if (token.type === 'dictStart') {
    const dict = new Map();
    for (;;) {
      const key = lexer.next();
      if (!key) throw new ContentStreamSyntaxError('Unterminated dictionary', token.start);
      if (key.type === 'dictEnd') return dict;
      if (key.type === 'junk') continue;
      if (!(key.value instanceof PdfName)) throw new ContentStreamSyntaxError('Dictionary key is not a name', key.start);
      const valueToken = lexer.next();
      if (!valueToken || valueToken.type === 'dictEnd') throw new ContentStreamSyntaxError('Dictionary value missing', key.start);
      dict.set(key.value.raw, readValue(lexer, valueToken));
    }
  }
  throw new ContentStreamSyntaxError(`Unexpected ${token.type}`, token.start);
}

const INLINE_COMPONENTS = { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4, I: 1, Indexed: 1 };

/** Byte length of an unfiltered inline image, or -1 if it can't be known. */
function inlineImageLength(dict) {
  const get = (...keys) => keys.map((k) => dict.get(k)).find((v) => v !== undefined);
  const length = get('L', 'Length');
  if (typeof length === 'number') return length;
  if (get('F', 'Filter') !== undefined) return -1;
  const width = get('W', 'Width');
  const height = get('H', 'Height');
  const isMask = get('IM', 'ImageMask') === true;
  let components = 1;
  let bits = isMask ? 1 : get('BPC', 'BitsPerComponent');
  if (!isMask) {
    const space = get('CS', 'ColorSpace');
    const name = space instanceof PdfName ? space.raw : Array.isArray(space) && space[0] instanceof PdfName ? space[0].raw : null;
    components = INLINE_COMPONENTS[name];
    if (!components) return -1;
  }
  if (typeof width !== 'number' || typeof height !== 'number' || typeof bits !== 'number') return -1;
  return Math.ceil((width * components * bits) / 8) * height;
}

/** True if the bytes after an "EI" candidate look like content-stream text. */
function looksLikeContentAfter(bytes, from) {
  const end = Math.min(bytes.length, from + 64);
  for (let i = from; i < end; i++) {
    const b = bytes[i];
    if (!isWhitespace(b) && (b < 0x20 || b > 0x7e)) return false;
  }
  return true;
}

function readInlineImage(lexer, biToken) {
  const dict = new Map();
  for (;;) {
    const key = lexer.next();
    if (!key) throw new ContentStreamSyntaxError('Inline image without ID', biToken.start);
    if (key.type === 'keyword' && key.value === 'ID') break;
    if (!(key.value instanceof PdfName)) throw new ContentStreamSyntaxError('Bad inline image key', key.start);
    const valueToken = lexer.next();
    if (!valueToken) throw new ContentStreamSyntaxError('Inline image value missing', key.start);
    dict.set(key.value.raw, readValue(lexer, valueToken));
  }

  const { bytes } = lexer;
  const dataStart = lexer.pos + 1; // one whitespace byte follows "ID"
  const isEI = (i) =>
    bytes[i] === 0x45 && bytes[i + 1] === 0x49 &&
    (i + 2 >= bytes.length || isWhitespace(bytes[i + 2]) || isDelimiter(bytes[i + 2]));

  let eiAt = -1;
  const length = inlineImageLength(dict);
  if (length >= 0) {
    let i = dataStart + length;
    while (i < bytes.length && isWhitespace(bytes[i])) i += 1;
    if (isEI(i)) eiAt = i;
  }
  if (eiAt === -1) {
    // Filtered data: look for "EI" between whitespace, followed by text.
    for (let i = dataStart; i < bytes.length - 1; i++) {
      if (isWhitespace(bytes[i - 1]) && isEI(i) && looksLikeContentAfter(bytes, i + 2)) {
        eiAt = i;
        break;
      }
    }
  }
  if (eiAt === -1) throw new ContentStreamSyntaxError('Inline image without EI', biToken.start);
  lexer.pos = eiAt + 2;
  return { operator: 'BI', operands: [dict], start: biToken.start, end: lexer.pos };
}

/**
 * Splits a content stream into operations.
 * @param {Uint8Array} bytes - decoded content
 * @returns {Array<{ operator: string, operands: any[], start: number, end: number }>}
 *   `start`..`end` covers the operands and the operator.
 */
export function parseContentStream(bytes) {
  const lexer = new Lexer(bytes);
  const operations = [];
  let operands = [];
  let start = -1;
  for (;;) {
    const token = lexer.next();
    if (!token) break;
    if (token.type === 'junk') continue;
    if (token.type === 'keyword' && !['true', 'false', 'null'].includes(token.value)) {
      if (token.value === 'BI') {
        operations.push(readInlineImage(lexer, token));
      } else {
        operations.push({ operator: token.value, operands, start: start === -1 ? token.start : start, end: token.end });
      }
      operands = [];
      start = -1;
      continue;
    }
    if (start === -1) start = token.start;
    operands.push(readValue(lexer, token));
  }
  return operations;
}

// ---------- Writing ----------

/** A number as PDF syntax: no exponent, at most six decimals. */
export function formatNumber(value) {
  if (!Number.isFinite(value)) return '0';
  const fixed = value.toFixed(6).replace(/\.?0+$/, '');
  return fixed === '-0' || fixed === '' ? '0' : fixed;
}

const HEX = '0123456789ABCDEF';

/** Content-stream syntax is bytes; generated text only uses ASCII. */
function latin1Bytes(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

export function formatHexString(bytes) {
  let out = '<';
  for (const b of bytes) out += HEX[b >> 4] + HEX[b & 15];
  return `${out}>`;
}

/** Writes a TJ operand: strings and numbers. */
export function formatTextArray(elements) {
  return `[${elements.map((e) => (typeof e === 'number' ? formatNumber(e) : formatHexString(e))).join(' ')}]`;
}

/**
 * Returns `bytes` with some byte ranges replaced. Replacements are padded
 * with spaces so they can't run into neighbouring tokens.
 * @param {Uint8Array} bytes
 * @param {Array<{ start: number, end: number, text: string }>} edits - non-overlapping
 */
export function spliceContent(bytes, edits) {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  const parts = [];
  let at = 0;
  for (const edit of sorted) {
    if (edit.start < at) throw new Error('Overlapping content edits.');
    parts.push(bytes.subarray(at, edit.start), latin1Bytes(` ${edit.text} `));
    at = edit.end;
  }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
