import { PDFDocument } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPdf, outputFileName } from '../src/pdf/export.js';
import { makeLabelledPdf } from './fixtures.js';
import {
  fileContainsText,
  linkTargets,
  pageDictionaryCount,
  rotations,
  textByPage,
} from './pdf-inspect.js';

let letterBytes;
let appendixBytes;

beforeAll(async () => {
  letterBytes = await makeLabelledPdf({ pages: 4, prefix: 'Page' });
  appendixBytes = await makeLabelledPdf({ pages: 2, prefix: 'Appendix' });
});

/** Fresh sources for every test: export tags source pages in memory. */
async function loadSources(entries) {
  const sources = new Map();
  for (const [id, bytes, name] of entries) {
    sources.set(id, { id, name, pdflibDoc: await PDFDocument.load(bytes, { updateMetadata: false }) });
  }
  return sources;
}

const page = (sourceId, sourceIndex, rotation = 0) => ({ sourceId, sourceIndex, rotation, annotations: [] });

describe('buildPdf', () => {
  it('round-trips every page in order', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const bytes = await buildPdf({ pages: [0, 1, 2, 3].map((i) => page('a', i)), sources });

    const text = await textByPage(bytes);
    expect(text).toHaveLength(4);
    text.forEach((t, i) => expect(t).toContain(`Page ${i + 1} body text`));
    expect(await pageDictionaryCount(bytes)).toBe(4);
    // Page 1 links to page 4.
    expect((await linkTargets(bytes))[0]).toEqual([3]);
  });

  it('leaves pages that are not exported out of the file entirely', async () => {
    // Page 1 links to page 4, so a plain copyPages() would drag page 4 along.
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const bytes = await buildPdf({ pages: [0, 1, 2].map((i) => page('a', i)), sources });

    expect(await textByPage(bytes)).toHaveLength(3);
    expect(await pageDictionaryCount(bytes)).toBe(3);
    expect(await fileContainsText(bytes, 'Page 4')).toBe(false);
    expect(await fileContainsText(bytes, 'Page 3')).toBe(true); // the check itself works
    // The link to the removed page no longer points anywhere.
    expect((await linkTargets(bytes))[0]).toEqual([null]);
  });

  it('keeps internal links pointing at the right page after reordering', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const bytes = await buildPdf({ pages: [page('a', 3), page('a', 1), page('a', 0)], sources });

    // Old page 1 is now third; its link targets old page 4, now first.
    expect((await linkTargets(bytes))[2]).toEqual([0]);
    expect(await pageDictionaryCount(bytes)).toBe(3);
  });

  it('sets each page\'s rotation', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const bytes = await buildPdf({ pages: [page('a', 0, 90), page('a', 1, 0), page('a', 2, 270)], sources });
    expect(await rotations(bytes)).toEqual([90, 0, 270]);
  });

  it('combines pages from several sources in model order', async () => {
    const sources = await loadSources([
      ['a', letterBytes, 'letter.pdf'],
      ['b', appendixBytes, 'appendix.pdf'],
    ]);
    const bytes = await buildPdf({ pages: [page('a', 0), page('b', 1), page('a', 1), page('b', 0)], sources });

    const text = await textByPage(bytes);
    expect(text.map((t) => t.match(/(Page|Appendix) \d/)[0])).toEqual(['Page 1', 'Appendix 2', 'Page 2', 'Appendix 1']);
    expect(await pageDictionaryCount(bytes)).toBe(4);
  });

  it('gives a repeated source page its own page object', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const bytes = await buildPdf({ pages: [page('a', 1, 0), page('a', 1, 90)], sources });
    expect(await rotations(bytes)).toEqual([0, 90]);
    expect(await pageDictionaryCount(bytes)).toBe(2);
  });

  it('can export the same sources repeatedly', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const first = await buildPdf({ pages: [page('a', 0)], sources });
    const second = await buildPdf({ pages: [page('a', 3), page('a', 0)], sources });
    expect(await textByPage(first)).toHaveLength(1);
    expect((await textByPage(second))[0]).toContain('Page 4');
  });

  it('refuses to build a document without pages', async () => {
    await expect(buildPdf({ pages: [], sources: new Map() })).rejects.toThrow(/no pages/);
  });
});

describe('outputFileName', () => {
  it('is named after the first page\'s file', () => {
    const sources = new Map([
      ['a', { name: 'Report.PDF' }],
      ['b', { name: 'other.pdf' }],
    ]);
    expect(outputFileName([{ sourceId: 'a' }], sources)).toBe('Report-edited.pdf');
    expect(outputFileName([{ sourceId: 'b' }, { sourceId: 'a' }], sources)).toBe('other-edited.pdf');
    expect(outputFileName([{ sourceId: 'x' }], sources)).toBe('document-edited.pdf');
  });
});
