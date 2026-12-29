import { describe, expect, it } from 'vitest';
import { createPagesFromSource, displaySize, normalizeRotation } from '../src/model.js';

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

describe('displaySize', () => {
  it('swaps width and height for sideways pages', () => {
    const page = { width: 612, height: 792, rotation: 0 };
    expect(displaySize(page)).toEqual({ width: 612, height: 792 });
    expect(displaySize({ ...page, rotation: 90 })).toEqual({ width: 792, height: 612 });
    expect(displaySize({ ...page, rotation: 180 })).toEqual({ width: 612, height: 792 });
    expect(displaySize({ ...page, rotation: 270 })).toEqual({ width: 792, height: 612 });
  });
});
