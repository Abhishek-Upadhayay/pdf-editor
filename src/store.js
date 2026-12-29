/**
 * Minimal observable store. State is replaced, never mutated, so subscribers
 * can compare `state` with `prev` by reference to find what changed.
 *
 * A subscriber may call set() itself. That update is applied at once, and
 * all subscribers are notified about it in a second pass, after the current
 * pass finishes, so every subscriber sees each change exactly once and in
 * order.
 */
export function createStore(initialState) {
  let state = initialState;
  const listeners = new Set();
  let notifying = false;
  let changedDuringNotify = false;

  return {
    get() {
      return state;
    },
    /** @param {object | ((state: object) => object | null)} update - fields to merge */
    set(update) {
      const before = state;
      const patch = typeof update === 'function' ? update(state) : update;
      if (!patch) return;
      state = { ...state, ...patch };
      if (notifying) {
        changedDuringNotify = true;
        return;
      }
      notifying = true;
      let prev = before;
      try {
        do {
          changedDuringNotify = false;
          const current = state;
          for (const listener of listeners) listener(current, prev);
          prev = current;
        } while (changedDuringNotify);
      } finally {
        notifying = false;
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
