/**
 * Trusted Types, which the production Content Security Policy enforces
 * (vite.config.js). With them, the browser refuses HTML strings and script
 * URLs that no policy approved, so even a bug that let text from a file
 * reach such a place couldn't inject markup or code.
 *
 * The app builds all its markup from elements, so this default policy
 * approves no HTML at all. The only scripts the app starts are its own
 * workers (PDF.js and OCR), from its own origin: script URLs from this
 * origin pass, any other is refused. Imported first, before anything can
 * start a worker.
 */
if (window.trustedTypes?.createPolicy) {
  window.trustedTypes.createPolicy('default', {
    createScriptURL(url) {
      if (new URL(url, document.baseURI).origin === window.location.origin) return url;
      throw new TypeError(`Refused to load a script from another origin: ${url}`);
    },
  });
}
