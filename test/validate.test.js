import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import {
  MAX_PDF_BYTES,
  UserFacingError,
  assertNotEncrypted,
  assertNotTooLarge,
  describeLoadError,
  looksLikePdf,
} from '../src/pdf/validate.js';
import { makeEncryptedPdf, makeLabelledPdf } from './fixtures.js';

const encode = (text) => new TextEncoder().encode(text);

describe('looksLikePdf', () => {
  it('accepts a header at the start', () => {
    expect(looksLikePdf(encode('%PDF-1.7\n%âãÏÓ\n'))).toBe(true);
  });

  it('accepts a header after some leading junk', () => {
    expect(looksLikePdf(encode(`${'x'.repeat(500)}%PDF-1.4`))).toBe(true);
  });

  it('rejects other files and headers beyond the first kilobyte', () => {
    expect(looksLikePdf(encode('Hello, world'))).toBe(false);
    expect(looksLikePdf(encode(`${'x'.repeat(2000)}%PDF-1.4`))).toBe(false);
    expect(looksLikePdf(new Uint8Array())).toBe(false);
  });

  it('accepts generated sample files', async () => {
    expect(looksLikePdf(await makeLabelledPdf({ pages: 1 }))).toBe(true);
  });
});

describe('assertNotEncrypted', () => {
  it('rejects documents that pdf-lib reports as encrypted', async () => {
    const doc = await PDFDocument.load(await makeEncryptedPdf(), { ignoreEncryption: true });
    expect(() => assertNotEncrypted(doc, 'locked.pdf')).toThrow(UserFacingError);
    expect(() => assertNotEncrypted(doc, 'locked.pdf')).toThrow(/“locked\.pdf” is password-protected or encrypted/);
  });

  it('accepts ordinary documents', async () => {
    const doc = await PDFDocument.load(await makeLabelledPdf({ pages: 1 }));
    expect(() => assertNotEncrypted(doc, 'a.pdf')).not.toThrow();
  });
});

describe('describeLoadError', () => {

  it('explains encrypted files rejected by PDF.js', async () => {
    const bytes = await makeEncryptedPdf();
    const error = await getDocument({ data: bytes, verbosity: 0 }).promise.catch((e) => e);
    expect(error.name).toBe('PasswordException');
    expect(describeLoadError(error, 'locked.pdf').message).toMatch(/password-protected/);
  });

  it('explains invalid files', async () => {
    const error = await getDocument({ data: encode('%PDF-1.7 garbage'), verbosity: 0 }).promise.catch((e) => e);
    expect(error.name).toBe('InvalidPDFException');
    expect(describeLoadError(error, 'bad.pdf').message).toBe('“bad.pdf” is damaged or isn\'t a valid PDF.');
  });

  it('keeps user-facing errors and wraps unknown ones', () => {
    const own = new UserFacingError('Already friendly');
    expect(describeLoadError(own, 'a.pdf')).toBe(own);
    const wrapped = describeLoadError(new TypeError('x is undefined'), 'a.pdf');
    expect(wrapped.message).toBe('Couldn\'t open “a.pdf”. The file may be damaged.');
    expect(wrapped.cause).toBeInstanceOf(TypeError);
  });
});

describe('assertNotTooLarge', () => {
  it('refuses files over the limit before they are read, with a message to show', () => {
    expect(() => assertNotTooLarge({ name: 'ok.pdf', size: MAX_PDF_BYTES })).not.toThrow();
    expect(() => assertNotTooLarge({ name: 'huge.pdf', size: MAX_PDF_BYTES + 1 })).toThrow(UserFacingError);
    expect(() => assertNotTooLarge({ name: 'huge.pdf', size: MAX_PDF_BYTES + 1 })).toThrow('“huge.pdf” is too large to edit here (over 300 MB).');
  });
});
