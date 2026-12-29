import { defineConfig } from 'vite';

// Content Security Policy for the production build. `connect-src 'self'`
// means the page can't send data to any other origin, which backs up the
// "everything stays on your device" promise. It is injected at build time
// only, because the dev server needs inline HMR connections.
// Serve the same policy as an HTTP header when deploying: a header also
// covers the PDF.js worker, which a <meta> tag does not.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // WebAssembly (not JavaScript eval) for the PDF.js decoders and OCR.
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "style-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy() {
  return {
    name: 'inject-content-security-policy',
    apply: 'build',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

export default defineConfig({
  plugins: [contentSecurityPolicy()],
  build: {
    // PDF.js 6 relies on modern JavaScript features.
    target: 'es2022',
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
});
