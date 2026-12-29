/**
 * Minimal observable store. State is replaced, never mutated, so subscribers
 * can compare `state` with `prev` by reference to find what changed.
 */
export function createStore(initialState) {
  let state = initialState;
  const listeners = new Set();

  return {
    get() {
      return state;
    },
    /** @param {object | ((state: object) => object)} update - fields to merge */
    set(update) {
      const prev = state;
      const patch = typeof update === 'function' ? update(prev) : update;
      if (!patch) return;
      state = { ...prev, ...patch };
      for (const listener of listeners) listener(state, prev);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
