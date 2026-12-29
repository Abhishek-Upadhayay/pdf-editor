const region = () => document.getElementById('toasts');

/**
 * Shows a short message in the bottom corner. The container is an aria-live
 * region, so screen readers announce it.
 * @param {string} message
 * @param {{ type?: 'info' | 'error', timeout?: number }} [options]
 */
export function showToast(message, { type = 'info', timeout = type === 'error' ? 8000 : 4000 } = {}) {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '×';
  close.addEventListener('click', () => toast.remove());
  toast.append(close);

  region().append(toast);
  if (timeout > 0) setTimeout(() => toast.remove(), timeout);
  return toast;
}
