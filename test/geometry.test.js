import { describe, expect, it } from 'vitest';
import {
  bottomLeftCorner,
  clampBoxPosition,
  maxScaleWithinBounds,
  offsetAlongAxes,
  screenRotation,
  textLineOrigin,
  viewportScale,
} from '../src/geometry.js';

describe('offsetAlongAxes', () => {
  const origin = { x: 100, y: 500 };

  it('moves right and down on an unrotated box', () => {
    expect(offsetAlongAxes(origin, 0, 10, 20)).toEqual({ x: 110, y: 480 });
  });

  it('follows the box when it is turned a quarter counterclockwise', () => {
    // Reading direction points up the page, "down" points right.
    expect(offsetAlongAxes(origin, 90, 10, 20)).toEqual({ x: 120, y: 510 });
  });

  it('handles upside-down and three-quarter turns exactly', () => {
    expect(offsetAlongAxes(origin, 180, 10, 20)).toEqual({ x: 90, y: 520 });
    expect(offsetAlongAxes(origin, 270, 10, 20)).toEqual({ x: 80, y: 490 });
    expect(offsetAlongAxes(origin, -90, 10, 20)).toEqual({ x: 80, y: 490 });
  });
});

describe('bottomLeftCorner', () => {
  it('is one box height below the top-left corner, along the box', () => {
    expect(bottomLeftCorner({ x: 50, y: 300, rotation: 0, height: 40 })).toEqual({ x: 50, y: 260 });
    expect(bottomLeftCorner({ x: 50, y: 300, rotation: 90, height: 40 })).toEqual({ x: 90, y: 300 });
  });
});

describe('textLineOrigin', () => {
  const metrics = { lineHeight: 1.2, baseline: 0.9 };

  it('puts each line one line-height further down', () => {
    const box = { x: 72, y: 700, rotation: 0, fontSize: 10 };
    expect(textLineOrigin(box, 0, metrics)).toEqual({ x: 72, y: 691 });
    expect(textLineOrigin(box, 1, metrics).y).toBeCloseTo(679);
  });

  it('turns with the annotation', () => {
    const box = { x: 72, y: 700, rotation: 270, fontSize: 10 };
    expect(textLineOrigin(box, 0, metrics)).toEqual({ x: 63, y: 700 });
  });
});

describe('screenRotation', () => {
  it('is zero for annotations created on the page as displayed', () => {
    expect(screenRotation(90, 90)).toBe(0);
    expect(screenRotation(0, 0)).toBe(0);
  });

  it('follows later page rotations clockwise', () => {
    expect(screenRotation(0, 90)).toBe(90);
    expect(screenRotation(90, 0)).toBe(270);
    expect(screenRotation(270, 90)).toBe(180);
  });
});

describe('viewportScale', () => {
  it('reads the scale from rotated and unrotated transforms', () => {
    expect(viewportScale({ transform: [2, 0, 0, -2, 0, 1584] })).toBe(2);
    expect(viewportScale({ transform: [0, 1.5, 1.5, 0, 0, 0] })).toBe(1.5);
  });
});

describe('maxScaleWithinBounds', () => {
  const bounds = { width: 500, height: 400 };
  const size = { width: 100, height: 50 };

  it('is limited by the nearest edge in the growth direction', () => {
    // Room for 400 px to the right (4x) and 300 px down (6x).
    expect(maxScaleWithinBounds({ left: 100, top: 100 }, size, 0, bounds)).toBe(4);
  });

  it('accounts for rotation', () => {
    // Turned 90° clockwise it grows left (by height) and down (by width).
    expect(maxScaleWithinBounds({ left: 100, top: 100 }, size, 90, bounds)).toBe(2);
    // Upside down it grows left and up.
    expect(maxScaleWithinBounds({ left: 300, top: 100 }, size, 180, bounds)).toBe(2);
  });
});

describe('clampBoxPosition', () => {
  const bounds = { width: 500, height: 400 };
  const size = { width: 100, height: 50 };

  it('leaves boxes that fit alone', () => {
    expect(clampBoxPosition({ left: 10, top: 10 }, size, 0, bounds)).toEqual({ left: 10, top: 10 });
  });

  it('pushes boxes back inside every edge', () => {
    expect(clampBoxPosition({ left: -20, top: 380 }, size, 0, bounds)).toEqual({ left: 0, top: 350 });
    expect(clampBoxPosition({ left: 450, top: -5 }, size, 0, bounds)).toEqual({ left: 400, top: 0 });
  });

  it('accounts for rotation around the top-left corner', () => {
    // Turned 90° clockwise, the box extends 50 px left and 100 px down.
    expect(clampBoxPosition({ left: 10, top: 350 }, size, 90, bounds)).toEqual({ left: 50, top: 300 });
    // Upside down, it extends left and up.
    expect(clampBoxPosition({ left: 20, top: 20 }, size, 180, bounds)).toEqual({ left: 100, top: 50 });
  });
});
