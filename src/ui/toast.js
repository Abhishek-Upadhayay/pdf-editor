import { leave } from './motion.js';

const region = () => document.getElementById('toasts');

/**
 * Shows a short message in the bottom corner. The container is an aria-live
 * region, so screen readers announce it. A line along its bottom shows how
 * long it stays; pointing at it keeps it until the pointer leaves.
 * @param {string} message
 * @param {{ type?: 'info' | 'error', timeout?: number, busy?: boolean }} [options] - `busy`
 *   shows a spinner, for work going on (with `timeout: 0`, until the caller removes it)
 */
export function showToast(message, { type = 'info', timeout = type === 'error' ? 8000 : 4000, busy = false } = {}) {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  if (busy) {
    const spinner = document.createElement('span');
    spinner.className = 'spinner toast-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    toast.append(spinner);
  }
  const text = document.createElement('span');
  text.className = 'toast-message';
  text.textContent = message;
  toast.append(text);

  let timer = 0;
  let remaining = timeout;
  let started = 0;
  const dismiss = () => {
    clearTimeout(timer);
    leave(toast);
  };

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '×';
  close.addEventListener('click', dismiss);
  toast.append(close);

  if (timeout > 0) {
    toast.classList.add('has-timer');
    toast.style.setProperty('--toast-timeout', `${timeout}ms`);
    const start = () => {
      if (timer) return;
      started = performance.now();
      timer = setTimeout(dismiss, remaining);
    };
    toast.addEventListener('mouseenter', () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = 0;
      remaining = Math.max(500, remaining - (performance.now() - started));
    });
    toast.addEventListener('mouseleave', start);
    start();
  }

  region().append(toast);
  return toast;
}
