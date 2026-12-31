import { defineConfig } from 'vite';

// Content Security Policy. `connect-src 'self'` means the page can't send
// data to any other origin, which backs up the "everything stays on your
// device" promise.
const POLICY = [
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
];

/**
 * The policy injected into index.html as a <meta> tag at build time (not in
 * the dev server, which needs inline HMR connections). It also requires
 * Trusted Types (src/trusted-types.js): no HTML strings, and scripts only
 * from this origin. Only the page gets that part: the OCR worker loads its
 * engine with importScripts(), which the policy would block in a worker.
 */
export const CONTENT_SECURITY_POLICY = [...POLICY, "require-trusted-types-for 'script'", 'trusted-types default'].join('; ');

/**
 * Headers to serve the app with. The header policy also covers the PDF.js
 * and OCR workers, which a <meta> tag does not, and forbids framing the app
 * (clickjacking), which only a header can.
 */
export const SECURITY_HEADERS = {
  'Content-Security-Policy': [...POLICY, "frame-ancestors 'none'"].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), midi=(), display-capture=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

// The dev server can't enforce the policy (HMR), but sends the rest.
const { 'Content-Security-Policy': _, ...DEV_HEADERS } = SECURITY_HEADERS;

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

/**
 * Writes the headers to dist/_headers, the file Netlify and Cloudflare Pages
 * read. Strict-Transport-Security is added there only: it's for HTTPS
 * hosting, and would stick to localhost in a browser.
 */
function headersFile() {
  return {
    name: 'write-security-headers',
    apply: 'build',
    generateBundle() {
      const headers = { ...SECURITY_HEADERS, 'Strict-Transport-Security': 'max-age=31536000' };
      const lines = Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`);
      this.emitFile({ type: 'asset', fileName: '_headers', source: `/*\n${lines.join('\n')}\n` });
    },
  };
}

export default defineConfig({
  plugins: [contentSecurityPolicy(), headersFile()],
  server: { headers: DEV_HEADERS },
  preview: { headers: SECURITY_HEADERS },
  build: {
    // PDF.js 6 relies on modern JavaScript features.
    target: 'es2022',
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
});
