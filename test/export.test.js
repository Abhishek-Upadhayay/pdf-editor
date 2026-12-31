import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPdf, outputFileName } from '../src/pdf/export.js';
import { regionFromTextItem } from '../src/pdf/text-layout.js';
import { makeHostilePdf, makeLabelledPdf, makeSignaturePng } from './fixtures.js';
import {
  activeContent,
  allObjects,
  decodedStreams,
  fileContainsText,
  imageObjectCount,
  imagePlacements,
  linkTargets,
  pageDictionaryCount,
  rotations,
  textByPage,
  textItems,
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
    const { bytes } = await buildPdf({ pages: [0, 1, 2, 3].map((i) => page('a', i)), sources });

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
    const { bytes } = await buildPdf({ pages: [0, 1, 2].map((i) => page('a', i)), sources });

    expect(await textByPage(bytes)).toHaveLength(3);
    expect(await pageDictionaryCount(bytes)).toBe(3);
    expect(await fileContainsText(bytes, 'Page 4')).toBe(false);
    expect(await fileContainsText(bytes, 'Page 3')).toBe(true); // the check itself works
    // The link to the removed page no longer points anywhere.
    expect((await linkTargets(bytes))[0]).toEqual([null]);
  });

  it('keeps internal links pointing at the right page after reordering', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const { bytes } = await buildPdf({ pages: [page('a', 3), page('a', 1), page('a', 0)], sources });

    // Old page 1 is now third; its link targets old page 4, now first.
    expect((await linkTargets(bytes))[2]).toEqual([0]);
    expect(await pageDictionaryCount(bytes)).toBe(3);
  });

  it('sets each page\'s rotation', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const { bytes } = await buildPdf({ pages: [page('a', 0, 90), page('a', 1, 0), page('a', 2, 270)], sources });
    expect(await rotations(bytes)).toEqual([90, 0, 270]);
  });

  it('combines pages from several sources in model order', async () => {
    const sources = await loadSources([
      ['a', letterBytes, 'letter.pdf'],
      ['b', appendixBytes, 'appendix.pdf'],
    ]);
    const { bytes } = await buildPdf({ pages: [page('a', 0), page('b', 1), page('a', 1), page('b', 0)], sources });

    const text = await textByPage(bytes);
    expect(text.map((t) => t.match(/(Page|Appendix) \d/)[0])).toEqual(['Page 1', 'Appendix 2', 'Page 2', 'Appendix 1']);
    expect(await pageDictionaryCount(bytes)).toBe(4);
  });

  it('gives a repeated source page its own page object', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const { bytes } = await buildPdf({ pages: [page('a', 1, 0), page('a', 1, 90)], sources });
    expect(await rotations(bytes)).toEqual([0, 90]);
    expect(await pageDictionaryCount(bytes)).toBe(2);
  });

  it('leaves no internal bookkeeping in the output', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const { bytes } = await buildPdf({ pages: [page('a', 1), page('a', 0)], sources });
    const { objects } = await allObjects(bytes);
    const tagged = objects.filter(([, obj]) => obj instanceof PDFDict && obj.has(PDFName.of('PDFEditorSourcePage')));
    expect(tagged).toEqual([]);
  });

  it('can export the same sources repeatedly', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const { bytes: first } = await buildPdf({ pages: [page('a', 0)], sources });
    const { bytes: second } = await buildPdf({ pages: [page('a', 3), page('a', 0)], sources });
    expect(await textByPage(first)).toHaveLength(1);
    expect((await textByPage(second))[0]).toContain('Page 4');
  });

  it('refuses to build a document without pages', async () => {
    await expect(buildPdf({ pages: [], sources: new Map() })).rejects.toThrow(/no pages/);
  });
});

describe('buildPdf with text annotations', () => {
  const metrics = { lineHeight: 1.2, baseline: 0.95 };
  const text = (props) => ({ id: 't', type: 'text', rotation: 0, fontSize: 20, color: '#000000', ...props });
  const round = (values) => values.map((v) => Math.round(v * 100) / 100);

  async function exportText(annotations, { rotation = 0 } = {}) {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const pages = [{ ...page('a', 0, rotation), annotations }];
    const result = await buildPdf({ pages, sources, textMetrics: metrics });
    const [items] = await textItems(result.bytes);
    return { ...result, added: items.filter((i) => !/Page 1/.test(i.str)) };
  }

  it('draws each line on the baseline the screen used', async () => {
    const { added } = await exportText([text({ x: 72, y: 700, text: 'Hello\nWorld' })]);
    expect(added.map((i) => i.str)).toEqual(['Hello', 'World']);
    // Baseline: 0.95 em below the top of the box, then 1.2 em per line.
    expect(round(added[0].transform)).toEqual([20, 0, 0, 20, 72, 681]);
    expect(round(added[1].transform)).toEqual([20, 0, 0, 20, 72, 657]);
  });

  it('turns text with its annotation rotation', async () => {
    // Created on a page displayed at 90°, so it reads upright on screen.
    const { added } = await exportText([text({ x: 300, y: 100, rotation: 90, text: 'Up' })], { rotation: 90 });
    // Reading direction is +y; "down" from the box top is +x.
    expect(round(added[0].transform)).toEqual([0, 20, -20, 0, 319, 100]);
  });

  it('keeps blank lines as space and skips empty annotations', async () => {
    const { added } = await exportText([
      text({ x: 72, y: 700, text: 'One\n\nThree' }),
      text({ id: 'empty', x: 72, y: 400, text: '   ' }),
    ]);
    expect(added.map((i) => i.str)).toEqual(['One', 'Three']);
    expect(added[1].transform[5]).toBeCloseTo(681 - 2 * 24);
  });

  it('replaces characters Helvetica cannot encode and reports how many', async () => {
    const { added, replacedCharacters } = await exportText([text({ x: 72, y: 700, text: 'Done ✓ – €5' })]);
    expect(added[0].str).toBe('Done ? – €5');
    expect(replacedCharacters).toBe(1);
  });

  it('uses the annotation color', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const pages = [{ ...page('a', 0), annotations: [text({ x: 72, y: 700, text: 'Red', color: '#ff0000' })] }];
    const { bytes } = await buildPdf({ pages, sources });
    const streams = await decodedStreams(bytes);
    expect(streams.some((s) => /\b1 0 0 rg\b/.test(s))).toBe(true);
  });
});

describe('buildPdf with images', () => {
  const images = new Map([['img1', { id: 'img1', bytes: makeSignaturePng() }]]);
  const image = (props) => ({ id: 'i', type: 'image', imageId: 'img1', rotation: 0, width: 200, height: 75, ...props });
  const round = (point) => point.map((v) => Math.round(v * 100) / 100);

  async function exportImages(annotationsByPage) {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const pages = annotationsByPage.map((annotations, i) => ({ ...page('a', i), annotations }));
    return (await buildPdf({ pages, sources, images })).bytes;
  }

  it('paints the image box with its top-left corner at (x, y)', async () => {
    const bytes = await exportImages([[image({ x: 100, y: 600 })]]);
    const [[placement]] = await imagePlacements(bytes);
    expect(round(placement.topLeft)).toEqual([100, 600]);
    expect(round(placement.bottomLeft)).toEqual([100, 525]);
    expect(round(placement.bottomRight)).toEqual([300, 525]);
  });

  it('turns the image with its annotation rotation', async () => {
    const bytes = await exportImages([[image({ x: 100, y: 600, rotation: 90 })]]);
    const [[placement]] = await imagePlacements(bytes);
    // Reading direction +y, "down" +x: the top-left corner stays put.
    expect(round(placement.topLeft)).toEqual([100, 600]);
    expect(round(placement.bottomLeft)).toEqual([175, 600]);
    expect(round(placement.bottomRight)).toEqual([175, 800]);
  });

  it('embeds an image once however many times it is placed', async () => {
    const once = await exportImages([[image({ x: 100, y: 600 })]]);
    const thrice = await exportImages([
      [image({ x: 100, y: 600 }), image({ id: 'i2', x: 100, y: 300 })],
      [image({ id: 'i3', x: 50, y: 50 })],
    ]);
    expect(await imageObjectCount(thrice)).toBe(await imageObjectCount(once));
    const placements = await imagePlacements(thrice);
    expect(placements.map((p) => p.length)).toEqual([2, 1]);
  });

  it('fails clearly if an image is missing', async () => {
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const pages = [{ ...page('a', 0), annotations: [image({ x: 0, y: 100, imageId: 'gone' })] }];
    await expect(buildPdf({ pages, sources, images })).rejects.toThrow(/Missing image gone/);
  });
});

describe('buildPdf with edited existing text', () => {
  const metrics = { lineHeight: 1.2, baseline: 0.9 };

  /** A replacement text box for the PDF.js item `item`, as the editor makes it. */
  function replacement(item, text, props = {}) {
    const region = regionFromTextItem(item);
    const fontSize = region.size;
    // Top-left corner: one baseline above the original baseline.
    const x = region.origin[0] + region.up[0] * metrics.baseline * fontSize;
    const y = region.origin[1] + region.up[1] * metrics.baseline * fontSize;
    return {
      id: `r-${text}`, type: 'text', x, y, rotation: 0, text, fontSize, color: '#000000',
      font: 'Helvetica-Bold', replaces: { region, text: item.str }, ...props,
    };
  }

  async function exportEdit(edit) {
    const [items] = await textItems(letterBytes);
    const body = items.find((i) => i.str === 'Page 1 body text');
    const sources = await loadSources([['a', letterBytes, 'letter.pdf']]);
    const annotations = edit(body);
    const pages = [{ ...page('a', 0), annotations }, page('a', 1)];
    const { bytes } = await buildPdf({ pages, sources, textMetrics: metrics });
    return { bytes, body };
  }

  it('replaces the original characters and draws the new text on the same baseline', async () => {
    const { bytes, body } = await exportEdit((item) => [replacement(item, 'Page 1 edited text')]);
    const [items, second] = await textItems(bytes);
    expect(items.map((i) => i.str)).toEqual(['Page 1', 'Page 1 edited text']);
    const edited = items[1];
    expect(edited.transform[4]).toBeCloseTo(body.transform[4], 3);
    expect(edited.transform[5]).toBeCloseTo(body.transform[5], 3);
    expect(edited.transform[0]).toBeCloseTo(body.transform[0], 3);
    // Other pages are untouched.
    expect(second.map((i) => i.str)).toEqual(['Page 2', 'Page 2 body text']);
    // The original wording is gone from the file, not hidden. (Page 2 still
    // has its own "body text", which shows the check can find text.)
    expect(await fileContainsText(bytes, 'Page 1 body text')).toBe(false);
    expect(await fileContainsText(bytes, 'body')).toBe(true);
  });

  it('deletes the text when the replacement is empty', async () => {
    const { bytes } = await exportEdit((item) => [replacement(item, '')]);
    const [items] = await textItems(bytes);
    expect(items.map((i) => i.str)).toEqual(['Page 1']);
    expect(await fileContainsText(bytes, 'Page 1 body text')).toBe(false);
  });

  it('uses the font the replacement asks for', async () => {
    const { bytes } = await exportEdit((item) => [replacement(item, 'Serif now', { font: 'Times-Italic' })]);
    const { doc } = await allObjects(bytes);
    const fontNames = doc.context
      .enumerateIndirectObjects()
      .filter(([, obj]) => obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Font'))
      .map(([, obj]) => obj.get(PDFName.of('BaseFont')).decodeText());
    expect(fontNames).toContain('Times-Italic');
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

  it('only uses characters that are safe in a file name', () => {
    const named = (name) => outputFileName([{ sourceId: 'a' }], new Map([['a', { name }]]));
    expect(named('../../etc/passwd.pdf')).toBe('_.._etc_passwd-edited.pdf');
    expect(named('a<b>:c"d|e?f*g\\h.pdf')).toBe('a_b__c_d_e_f_g_h-edited.pdf');
    // A right-to-left override could make "invoice‮fdp.exe" look like a PDF.
    expect(named('invoice\u202Efdp.exe.pdf')).toBe('invoice_fdp.exe-edited.pdf');
    expect(named('line\nbreak.pdf')).toBe('line_break-edited.pdf');
    expect(named('...pdf')).toBe('document-edited.pdf');
    expect(named(`${'x'.repeat(300)}.pdf`)).toBe(`${'x'.repeat(120)}-edited.pdf`);
    // Other scripts are fine.
    expect(named('निदेशालय पत्र.pdf')).toBe('निदेशालय पत्र-edited.pdf');
  });
});

describe('buildPdf removes active content', () => {
  it('saves no scripts, launches or remote files, and keeps web links and page links', async () => {
    const sources = await loadSources([['a', await makeHostilePdf(), 'hostile.pdf']]);
    const { bytes } = await buildPdf({ pages: [page('a', 0), page('a', 1)], sources });
    const { doc: out, dicts, actionTypes, uris, triggers, openAction, namedScripts } = await activeContent(bytes);
    expect(actionTypes).toEqual(['GoTo', 'URI', 'URI']);
    expect(uris).toEqual(['https://example.com/next', 'https://example.com/report']);
    expect(triggers).toBe(false);
    expect(openAction).toBe(false);
    expect(namedScripts).toBe(false);
    // The page link still goes to page 2; the links themselves stay.
    const goTo = dicts.find((dict) => dict.get(PDFName.of('S')) === PDFName.of('GoTo'));
    expect(goTo.lookup(PDFName.of('D')).get(0)).toBe(out.getPages()[1].ref);
    const links = dicts.filter((dict) => dict.get(PDFName.of('Subtype')) === PDFName.of('Link'));
    expect(links).toHaveLength(6);
  });
});
