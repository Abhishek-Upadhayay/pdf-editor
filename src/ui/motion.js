/**
 * Helpers for the interface's animations. The animations themselves are
 * CSS (styles.css): a class starts one, and these wait for it to end. With
 * reduced motion, animations take 1 ms, so everything still ends.
 */

/** Waits for an element's own animation to end (not a pseudo-element's). */
function afterAnimation(el, done, fallback) {
  let timer = 0;
  const finish = () => {
    clearTimeout(timer);
    el.removeEventListener('animationend', onEnd);
    done();
  };
  const onEnd = (event) => {
    if (event.target === el && !event.pseudoElement) finish();
  };
  el.addEventListener('animationend', onEnd);
  // In case the animation doesn't run, e.g. in a hidden part of the page.
  timer = setTimeout(finish, fallback);
}

/** Plays the element's leaving animation (`is-leaving`), then removes it. */
export function leave(el, { fallback = 600 } = {}) {
  if (!el.isConnected || el.classList.contains('is-leaving')) return;
  el.classList.add('is-leaving');
  afterAnimation(el, () => el.remove(), fallback);
}

/** Drops a class that only plays an entrance, once it has played. */
export function settle(el, className, { fallback = 2000 } = {}) {
  afterAnimation(el, () => el.classList.remove(className), fallback);
}

const flashes = new WeakMap();

/** Adds a class for `duration` ms, restarting its animation if it's on. */
export function flash(el, className, duration) {
  clearTimeout(flashes.get(el));
  el.classList.remove(className);
  void el.offsetWidth; // so the animation starts again
  el.classList.add(className);
  flashes.set(el, setTimeout(() => el.classList.remove(className), duration));
}
