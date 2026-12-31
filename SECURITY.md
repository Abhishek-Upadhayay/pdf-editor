# Security

PDF Editor runs entirely in the browser. Files are opened, edited and
saved on the device; there is no server that receives them. This page
covers what protects people using it, how to deploy it safely, and how
to report a problem.

## Reporting a vulnerability

Please report security problems privately, through
[GitHub's private vulnerability reporting](https://github.com/Abhishek-Upadhayay/pdf-editor/security/advisories/new),
not in a public issue. Include the steps or a file that shows the
problem. If that form isn't available, open an issue that only says you
have a security report, without any details, and wait to be contacted.

## What protects users

**Nothing leaves the device.**
- The Content Security Policy allows connections only to the app's own
  origin (`connect-src 'self'`).
- Fonts, OCR data and the Hindi word list are served by the app itself.
  The build downloads them once and checks each against its SHA-256 in
  `scripts/assets.lock.json`.
- Browser tests check that a full session makes no request to another
  origin (`e2e/privacy.spec.js`).

**No code from files or pages runs.**
- PDF.js only draws pages. The editor never runs a PDF's JavaScript and
  doesn't follow its links. PDF.js 6 contains no `eval`, and XFA forms
  aren't rendered.
- Text from files (names, page text, OCR results) is only ever set as
  text, never as HTML.
- In the production build, the policy also requires Trusted Types
  (`src/trusted-types.js`). The browser then refuses any HTML string and
  any script from another origin, even if a bug let one through.
- No inline scripts or styles are allowed, and `eval` isn't either.
  WebAssembly is allowed, for the PDF.js decoders and OCR.

**Saved files carry no active content.** The download is a new
document:
- The original's document-level scripts and open actions aren't copied.
- On the pages, `src/pdf/hygiene.js` removes:
  - actions that run when a page opens or closes
  - field and annotation triggers
  - links that run JavaScript, start programs, submit or import data,
    play media, or open other files, which can leak Windows credentials
    through a network path
- Links to pages and to web or mail addresses stay.

**Hostile files can't exhaust the tab.**
- PDFs over 300 MB are refused before they're read.
- Signature images over 25 MB, or over 50 megapixels, are refused before
  their pixels are decoded.
- OCR skips images over 40 megapixels.

**The app can't be framed.** It's served with `frame-ancestors 'none'`
and `X-Frame-Options: DENY`, so other sites can't overlay it to trick
clicks (clickjacking).

**Saved file names are safe.** Path separators, control characters and
bidi controls that could disguise an extension are replaced.

## Deploying

`npm run build` writes the policy into `dist/index.html` as a `<meta>`
tag. A tag can't do everything, so also send these HTTP headers:

- A header policy also covers the PDF.js and OCR workers, which a tag
  doesn't.
- `frame-ancestors` only works as a header.

The build writes them to `dist/_headers`, which Netlify and Cloudflare
Pages read as they are, and `npm run preview` sends them. For other
servers, copy them from `dist/_headers`:

| Header | Value |
|---|---|
| `Content-Security-Policy` | the policy in `vite.config.js`, with `frame-ancestors 'none'` |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | camera, microphone, location, payment, USB, serial, MIDI and screen capture off |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin` |
| `Strict-Transport-Security` | `max-age=31536000` (HTTPS only) |

For example, with nginx:

```nginx
add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' blob: data:; font-src 'self' data:; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" always;
add_header X-Content-Type-Options nosniff always;
add_header X-Frame-Options DENY always;
add_header Referrer-Policy no-referrer always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), midi=(), display-capture=()" always;
add_header Cross-Origin-Opener-Policy same-origin always;
add_header Cross-Origin-Resource-Policy same-origin always;
add_header Strict-Transport-Security "max-age=31536000" always;
types { text/javascript mjs; application/wasm wasm; }
```

Serve the app over HTTPS.

## Checks

- `npm audit` reported no known vulnerabilities in the dependencies,
  development ones included, in December 2026. Run it before releases.
- `e2e/security.spec.js` checks the protections above in a browser:
  - the headers on the page and the workers
  - Trusted Types refusing HTML strings, scripts from other origins and
    new policies
  - PDF.js still using its own worker
  - a hostile PDF opening without running anything and saving without its
    scripts
  - an oversized image being refused before it's decoded
- `test/export.test.js` checks what saved files keep and lose, and how
  they're named.
