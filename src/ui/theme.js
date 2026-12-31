/**
 * The light and dark themes. public/theme.js picks one before the page is
 * drawn: the last one chosen with the switch, or else the system's. Here,
 * the switch, and following the system while nothing was chosen. Only the
 * interface changes: pages stay white paper.
 */

const STORAGE_KEY = 'pdf-editor.theme';

function chosen() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null; // storage is blocked
  }
}

/** @param {HTMLButtonElement} button - a toggle (aria-pressed: dark is on) */
export function createThemeSwitch(button) {
  const root = document.documentElement;
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let easing = 0;

  function apply(theme, { ease = false } = {}) {
    if (ease) {
      // Colors ease over for a moment (styles.css).
      root.classList.add('is-switching-theme');
      clearTimeout(easing);
      easing = setTimeout(() => root.classList.remove('is-switching-theme'), 320);
    }
    root.dataset.theme = theme;
    button.setAttribute('aria-pressed', String(theme === 'dark'));
  }

  button.addEventListener('click', () => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Private browsing: the choice lasts for this visit.
    }
    apply(next, { ease: true });
  });

  system.addEventListener('change', () => {
    if (!chosen()) apply(system.matches ? 'dark' : 'light', { ease: true });
  });

  apply(root.dataset.theme === 'dark' ? 'dark' : 'light');
}
