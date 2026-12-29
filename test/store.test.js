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

  it('stops notifying after unsubscribe', () => {
    const store = createStore({});
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.set({ x: 1 });
    expect(listener).not.toHaveBeenCalled();
  });
});
