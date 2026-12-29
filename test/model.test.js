import { describe, expect, it } from 'vitest';
import {
  createPagesFromSource,
  deletePage,
  displaySize,
  dropIndexToTarget,
  movePage,
  normalizeRotation,
  pageAfterDeletion,
  rotatePage,
} from '../src/model.js';

const ids = (pages) => pages.map((p) => p.id);
const makePages = (...names) => names.map((id) => ({ id }));

describe('normalizeRotation', () => {
  it.each([
    [0, 0],
    [90, 90],
    [-90, 270],
    [360, 0],
    [450, 90],
    [-540, 180],
  ])('%i -> %i', (input, expected) => {
    expect(normalizeRotation(input)).toBe(expected);
  });
});

describe('createPagesFromSource', () => {
  it('creates one model page per source page, in order', () => {
    const source = {
      id: 's1',
      pages: [
        { width: 612, height: 792, rotation: 0 },
        { width: 595, height: 842, rotation: -90 },
      ],
    };
    const pages = createPagesFromSource(source);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toMatchObject({ sourceId: 's1', sourceIndex: 0, rotation: 0, width: 612, height: 792, annotations: [] });
    expect(pages[1]).toMatchObject({ sourceId: 's1', sourceIndex: 1, rotation: 270 });
    expect(pages[0].id).not.toBe(pages[1].id);
  });
});

describe('movePage', () => {
  const pages = makePages('a', 'b', 'c', 'd');

  it('moves a page down or up to the given final index', () => {
    expect(ids(movePage(pages, 'a', 2))).toEqual(['b', 'c', 'a', 'd']);
    expect(ids(movePage(pages, 'd', 0))).toEqual(['d', 'a', 'b', 'c']);
    expect(ids(movePage(pages, 'b', 3))).toEqual(['a', 'c', 'd', 'b']);
  });

  it('clamps the target and leaves the input untouched', () => {
    expect(ids(movePage(pages, 'b', 99))).toEqual(['a', 'c', 'd', 'b']);
    expect(ids(movePage(pages, 'c', -5))).toEqual(['c', 'a', 'b', 'd']);
    expect(ids(pages)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('returns the same array when nothing moves', () => {
    expect(movePage(pages, 'b', 1)).toBe(pages);
    expect(movePage(pages, 'missing', 0)).toBe(pages);
  });
});

describe('rotatePage', () => {
  const pages = [
    { id: 'a', rotation: 0 },
    { id: 'b', rotation: 90 },
  ];

  it('rotates only the given page, wrapping around', () => {
    const right = rotatePage(pages, 'b', 90);
    expect(right.map((p) => p.rotation)).toEqual([0, 180]);
    expect(right[0]).toBe(pages[0]); // untouched pages keep their identity
    expect(rotatePage(pages, 'a', -90)[0].rotation).toBe(270);
    expect(rotatePage([{ id: 'c', rotation: 270 }], 'c', 90)[0].rotation).toBe(0);
  });
});

describe('deletePage', () => {
  const pages = makePages('a', 'b', 'c');

  it('removes the page', () => {
    expect(ids(deletePage(pages, 'b'))).toEqual(['a', 'c']);
    expect(ids(pages)).toEqual(['a', 'b', 'c']);
  });

  it('keeps the last remaining page and ignores unknown ids', () => {
    const single = makePages('only');
    expect(deletePage(single, 'only')).toBe(single);
    expect(deletePage(pages, 'missing')).toBe(pages);
  });
});

describe('pageAfterDeletion', () => {
  const pages = makePages('a', 'b', 'c');

  it('picks the page that moves into the deleted slot', () => {
    expect(pageAfterDeletion(pages, 'a')).toBe('b');
    expect(pageAfterDeletion(pages, 'b')).toBe('c');
  });

  it('picks the new last page when the last one is deleted', () => {
    expect(pageAfterDeletion(pages, 'c')).toBe('b');
  });

  it('returns null when nothing is left', () => {
    expect(pageAfterDeletion(makePages('a'), 'a')).toBe(null);
  });
});

describe('dropIndexToTarget', () => {
  it('accounts for the slot the dragged item leaves behind', () => {
    // Dragging item 1 to "before item 3" ends at index 2.
    expect(dropIndexToTarget(1, 3)).toBe(2);
    // Dragging item 3 to "before item 1" ends at index 1.
    expect(dropIndexToTarget(3, 1)).toBe(1);
    // Dropping right before or after itself is a no-op.
    expect(dropIndexToTarget(2, 2)).toBe(2);
    expect(dropIndexToTarget(2, 3)).toBe(2);
    // After the last item.
    expect(dropIndexToTarget(0, 4)).toBe(3);
  });

  it('agrees with movePage', () => {
    const pages = makePages('a', 'b', 'c', 'd');
    const target = dropIndexToTarget(0, 4);
    expect(ids(movePage(pages, 'a', target))).toEqual(['b', 'c', 'd', 'a']);
  });
});

describe('displaySize', () => {
  it('swaps width and height for sideways pages', () => {
    const page = { width: 612, height: 792, rotation: 0 };
    expect(displaySize(page)).toEqual({ width: 612, height: 792 });
    expect(displaySize({ ...page, rotation: 90 })).toEqual({ width: 792, height: 612 });
    expect(displaySize({ ...page, rotation: 180 })).toEqual({ width: 612, height: 792 });
    expect(displaySize({ ...page, rotation: 270 })).toEqual({ width: 792, height: 612 });
  });
});
