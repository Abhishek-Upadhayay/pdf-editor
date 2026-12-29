import { describe, expect, it } from 'vitest';
import {
  ContentStreamSyntaxError,
  PdfName,
  PdfString,
  formatNumber,
  formatTextArray,
  parseContentStream,
  spliceContent,
} from '../src/pdf/content-stream.js';

const bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const text = (b) => String.fromCharCode(...b);
const parse = (source) => parseContentStream(bytes(source));

describe('parseContentStream', () => {
  it('splits operators and keeps their operands', () => {
    const ops = parse('q 1 0 0 1 72 720 cm BT /F1 12 Tf (Hi) Tj ET Q');
    expect(ops.map((o) => o.operator)).toEqual(['q', 'cm', 'BT', 'Tf', 'Tj', 'ET', 'Q']);
    expect(ops[1].operands).toEqual([1, 0, 0, 1, 72, 720]);
    expect(ops[3].operands[0]).toBeInstanceOf(PdfName);
    expect(ops[3].operands[0].raw).toBe('F1');
    expect(text(ops[4].operands[0].bytes)).toBe('Hi');
  });

  it('records the byte range of each operation, operands included', () => {
    const source = 'BT  /F1 12 Tf\n(Hi) Tj ET';
    const ops = parse(source);
    expect(source.slice(ops[1].start, ops[1].end)).toBe('/F1 12 Tf');
    expect(source.slice(ops[2].start, ops[2].end)).toBe('(Hi) Tj');
  });

  it('reads literal strings with escapes and nested parentheses', () => {
    const [op] = parse('(a\\(b\\) (nested) \\\\ \\n\\101\\7 x\\\ny) Tj');
    expect(text(op.operands[0].bytes)).toBe('a(b) (nested) \\ \nA\x07 xy');
  });

  it('reads hex strings, ignoring whitespace and padding an odd digit', () => {
    const [op] = parse('<48 65 6c6C 6>Tj');
    expect(op.operands[0].hex).toBe(true);
    expect(Array.from(op.operands[0].bytes)).toEqual([0x48, 0x65, 0x6c, 0x6c, 0x60]);
  });

  it('reads TJ arrays and marked-content dictionaries', () => {
    const ops = parse('/Span <</ActualText (x) /MCID 3>> BDC [(A) -120 (B) 5.5] TJ EMC');
    expect(ops[0].operator).toBe('BDC');
    expect(ops[0].operands[1].get('MCID')).toBe(3);
    const [a, n, b, m] = ops[1].operands[0];
    expect([text(a.bytes), n, text(b.bytes), m]).toEqual(['A', -120, 'B', 5.5]);
  });

  it('reads numbers the way viewers do', () => {
    const [op] = parse('.5 -.25 +3 -0 1. 12 Tz');
    expect(op.operands).toEqual([0.5, -0.25, 3, -0, 1, 12]);
  });

  it('skips comments', () => {
    const ops = parse('% a comment (with a string\nq % another\nQ');
    expect(ops.map((o) => o.operator)).toEqual(['q', 'Q']);
  });

  it('skips the binary data of inline images', () => {
    // 2×2 RGB, 8 bits: 12 bytes, which happen to contain "EI" and "(".
    const data = 'EI (EI)\x00\xff\x10\x11a';
    const source = `q BI /W 2 /H 2 /CS /RGB /BPC 8 ID ${data}\nEI Q BT (after) Tj ET`;
    const ops = parse(source);
    expect(ops.map((o) => o.operator)).toEqual(['q', 'BI', 'Q', 'BT', 'Tj', 'ET']);
    expect(source.slice(ops[1].start, ops[1].end)).toMatch(/^BI .*EI$/s);
    expect(text(ops[4].operands[0].bytes)).toBe('after');
  });

  it('finds the end of filtered inline images by looking for EI', () => {
    const source = 'BI /W 4 /H 4 /CS /G /BPC 8 /F /AHx ID 00ff00ffEI\nEI Q';
    const ops = parse(source);
    expect(ops.map((o) => o.operator)).toEqual(['BI', 'Q']);
  });

  it('reports broken syntax', () => {
    expect(() => parse('(unterminated Tj')).toThrow(ContentStreamSyntaxError);
    expect(() => parse('[1 2 Tj')).toThrow(ContentStreamSyntaxError);
  });
});

describe('writing', () => {
  it('formats numbers without exponents', () => {
    expect(formatNumber(1e-7)).toBe('0');
    expect(formatNumber(-0.000001)).toBe('-0.000001');
    expect(formatNumber(123456789.5)).toBe('123456789.5');
    expect(formatNumber(-0)).toBe('0');
    expect(formatNumber(2)).toBe('2');
  });

  it('formats TJ arrays as hex strings and numbers', () => {
    expect(formatTextArray([bytes('Hi'), -250.5, new Uint8Array([0, 255])])).toBe('[<4869> -250.5 <00FF>]');
  });

  it('splices replacements into the original bytes', () => {
    const source = 'BT (abc) Tj (keep) Tj ET';
    const ops = parse(source);
    const out = spliceContent(bytes(source), [{ start: ops[1].start, end: ops[1].end, text: '[(a)] TJ' }]);
    expect(text(out)).toBe('BT  [(a)] TJ  (keep) Tj ET');
    expect(parseContentStream(out).map((o) => o.operator)).toEqual(['BT', 'TJ', 'Tj', 'ET']);
  });

  it('round-trips strings through hex', () => {
    const [op] = parse('(\\(\\)\\\\\\r) Tj');
    const [again] = parse(`${formatTextArray([op.operands[0].bytes])} TJ`);
    expect(again.operands[0][0]).toBeInstanceOf(PdfString);
    expect(Array.from(again.operands[0][0].bytes)).toEqual([0x28, 0x29, 0x5c, 0x0d]);
  });
});
