import { describe, expect, it, vi } from 'vitest';
import { createStore } from '../src/store.js';

describe('createStore', () => {
  it('merges patches and notifies subscribers with the previous state', () => {
    const store = createStore({ a: 1, b: 2 });
    const listener = vi.fn();
    store.subscribe(listener);

    store.set({ b: 3 });

    expect(store.get()).toEqual({ a: 1, b: 3 });
    expect(listener).toHaveBeenCalledWith({ a: 1, b: 3 }, { a: 1, b: 2 });
  });

  it('accepts an updater function and ignores empty results', () => {
    const store = createStore({ count: 1 });
    const listener = vi.fn();
    store.subscribe(listener);

    store.set((s) => ({ count: s.count + 1 }));
    store.set(() => null);

    expect(store.get().count).toBe(2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('notifies every subscriber of updates made by a subscriber, in order', () => {
    const store = createStore({ page: 1, selection: 'x' });
    // Clears the selection whenever the page changes.
    store.subscribe((state, prev) => {
      if (state.page !== prev.page && state.selection) store.set({ selection: null });
    });
    const seen = [];
    store.subscribe((state, prev) => seen.push([prev.page, prev.selection, state.page, state.selection]));

    store.set({ page: 2 });

    expect(store.get()).toEqual({ page: 2, selection: null });
    expect(seen).toEqual([
      [1, 'x', 2, 'x'],
      [2, 'x', 2, null],
    ]);
  });

  it('stops notifying after unsubscribe', () => {
    const store = createStore({});
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.set({ x: 1 });
    expect(listener).not.toHaveBeenCalled();
  });
});
