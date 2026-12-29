/**
 * Saves bytes as a file through a temporary object URL. Nothing leaves the
 * browser: the "download" is a copy from memory to disk.
 * @param {Uint8Array} bytes
 * @param {string} fileName
 */
export function downloadBytes(bytes, fileName) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  // Revoking right away can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
