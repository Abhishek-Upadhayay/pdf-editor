# PDF Editor

A PDF editor that runs entirely in the browser. Open a PDF, reorder,
rotate and delete pages, merge in other PDFs, change the text that's
already in it (including text in scanned pages and other images), add text
and signature images, and download the result. Files never leave the device: there is no
server-side processing, and the production build's Content Security Policy
blocks requests to any other origin.

Built with [PDF.js](https://mozilla.github.io/pdf.js/) (viewing) and
[pdf-lib](https://pdf-lib.js.org/) (writing), vanilla JavaScript and Vite.
See [PLAN.md](PLAN.md) for the design.

## Features

| Feature | How |
|---|---|
| Open | **Open**, or drop PDF files onto the page. Several files open as one document. |
| View | Thumbnails on the left, the current page on the right. **Fit width**, zoom in or out, Page Up/Down. |
| Reorder | Drag thumbnails, or use **Move page earlier/later** (↑ ↓). |
| Rotate | **Rotate left/right** (⟲ ⟳). Pages that were already rotated in the file stay correct. |
| Delete | **Delete page** (trash icon). The last page can't be deleted. |
| Merge | **Add PDF**, or drop files onto an open document. Pages are added at the end. |
| Edit existing text | Turn on **Edit text**, click any text in the PDF and type. The original characters are removed from the file, not covered up. **Restore original** undoes an edit. |
| Edit text in images | With **Edit text** on, click **Find text in images**. The app reads the text in the page's images (OCR, on this device), then you click a line and type. The old words are painted out of the picture and the new ones are drawn as real text. Scanned pages that already have a text layer can be edited right away. |
| Add text | **Add text**, then type. Set font (Sans, Serif, Mono), bold, italic, size and color in the blue bar. Double-click (or Enter) to edit again. |
| Signature | **Add signature** and pick an image (PNG, JPEG, WebP, …). Drag the corner handle to resize. |
| Download | **Download** saves `<name>-edited.pdf`. |

Text and signatures can be dragged, or moved with the arrow keys (1 pt; Shift: 10 pt).
Delete removes the selected item, Escape deselects it, and **+** / **−** resize a signature.

When you edit existing text, the new text gets the original's position,
size and color, in the closest standard font (Helvetica, Times or Courier,
with bold and italic). Deleting edited text deletes it from the PDF. While
**Edit text** is on, deleted text shows struck through, so you can select it
and restore it.

Leaving the page or opening another file with edits that haven't been
downloaded asks for confirmation first.

## Getting started

Requires Node.js 22.13 or later.

```sh
npm install
npm run dev       # http://localhost:5173
npm run build     # static site in dist/
npm run preview   # serve dist/ locally
```

`npm run dev` and `npm run build` first copy PDF.js's runtime files (CMaps,
standard fonts, wasm image decoders) into `public/pdfjs/`, so they are served
from the app's own origin.

`node scripts/make-fixtures.mjs` writes sample PDFs and a signature image to
`fixtures/` for trying the editor by hand.

## Tests

```sh
npm test                                # unit tests (Vitest, Node)
npx playwright install chromium         # once
npm run test:e2e                        # browser tests against the dev server
E2E_TARGET=preview npm run test:e2e     # browser tests against the production build
```

- Unit tests cover the page model, coordinate math, text handling, reading
  content streams, finding and erasing existing text, and the export. Exported files are read back with PDF.js to check page order,
  rotation, and where text and images were drawn.
- Browser tests cover every feature end to end, including the downloaded
  file. They also check:
  - Text and images in the downloaded PDF sit within 2 px of where they
    appeared on screen, on rotated, cropped and small pages.
  - In every font and style, text in the PDF has the same baseline (within
    0.75 px) and width (within 0.5 px) as on screen.
  - Edited existing text is gone from the downloaded file, other text on
    the page doesn't move, and a shared letterhead changes on one page only.
  - OCR finds the lines of a scanned page. After an edit, the old words'
    pixels are gone from the saved image, and the other lines are intact.
  - OCR makes no requests to other origins and causes no CSP violations.
  - A full session makes no requests to other origins and causes no CSP
    violations.

## Deploying

`dist/` is a static site; host it anywhere. About 15 MB of it is the OCR
engine (three builds for different browsers) and its language data. A
browser downloads about 7 MB of that, only when OCR is first used.

- Also send the Content Security Policy from `vite.config.js` as an HTTP
  header. The `<meta>` tag doesn't cover the PDF.js and OCR workers. The
  policy allows WebAssembly (`'wasm-unsafe-eval'`), which both need.
- Serve `.mjs` files as `text/javascript`. Some older servers don't.
- For a sub-path, build with `npx vite build --base=/your/path/`.

## How it works

- **Model.** Source files are never modified. The document is a list of
  pages that point into the sources, each with a rotation and annotations.
  See `src/model.js`.
- **Coordinates.** Annotations are stored in PDF points on the unrotated
  page, so they turn with the page when it's rotated. PDF.js viewports
  convert between screen and PDF coordinates, which also handles crop boxes.
  See `src/geometry.js`.
- **Text matches the screen.** On screen, text uses Liberation Sans, the font
  PDF.js substitutes for Helvetica. The app measures where the browser puts
  the baseline, and the export draws Helvetica at exactly that baseline.
  Kerning is off on screen because pdf-lib doesn't kern.
- **Editing existing text.** The app reads the page's content stream itself
  (`src/pdf/content-stream.js`) and works out where every character is drawn
  (`src/pdf/text-layout.js`): text matrices, spacing, font widths, and text
  inside form XObjects. To edit a line, it removes exactly those characters
  and puts a TJ offset of the same width in their place, so nothing else on
  the page moves (`src/pdf/edit-text.js`). Text inside a shared form, such as
  a letterhead, is changed in a copy used only by that page. Pages with
  edits are shown from a copy made the same way as the download, so the
  screen shows what the file will contain (`src/pdf/preview.js`).
- **Editing text in images.** OCR uses [Tesseract.js](https://tesseract.projectnaptha.com/)
  (`src/ui/ocr.js`). Its WebAssembly engine and English language data are
  served by the app, like the PDF.js files, and load the first time you
  use it (about 7 MB). An image is decoded by drawing it alone with PDF.js,
  so every image format a PDF can hold works (`src/ui/image-pixels.js`).
  To change a line, the app paints over it with the surrounding colours,
  saves a new copy of the image, and draws that copy instead of the
  original, which then leaves the file (`src/pdf/image-text.js`).
- **Deleted pages are really gone.** pdf-lib's `copyPages` follows links and
  annotation back-references, so it can copy pages you deleted into the
  output without showing them. The export redirects those references to the
  matching kept page, or to nothing, and drops every unreferenced object
  before saving. See `src/pdf/hygiene.js`.

## Known limitations (V1)

- Encrypted or password-protected PDFs can't be opened. pdf-lib can't write
  them back.
- These aren't carried over to the output:
  - bookmarks (outlines)
  - document-level form data; fields still show their current appearance
  - named destinations
  - document metadata
- Text uses the standard Helvetica, Times and Courier fonts, which cover
  Latin-1 and common symbols. Other characters, such as ✓, emoji or CJK,
  are saved as "?". The app warns while you type and after downloading.
- Edited existing text is redrawn in a standard font, not the PDF's own
  embedded font, so it can look slightly different from the text around it.
- Edited text doesn't reflow. A longer replacement can run into the text
  after it on the same line; you can move it or make it smaller.
- Some text can't be edited, and the app says why when you click it:
  - vertical text (some Chinese, Japanese and Korean documents)
  - fonts with encodings the editor can't read yet
- Text in images:
  - OCR reads English only, and printed text, not handwriting. Blurry or
    tiny text may not be found.
  - The old words are painted over with the colours around them. On plain
    paper or flat colour that's invisible; on a busy photo it leaves a
    smooth patch.
  - The edited image is saved again (as JPEG at 92% quality if it was a
    JPEG, otherwise as PNG), so the file can get somewhat larger.
  - Images drawn at an angle, and images over 40 megapixels, aren't read.
- Text doesn't wrap. A long line can run past the page edge, where the PDF
  cuts it off.
- Some PDFs share one resource dictionary across all pages. For those,
  images or fonts used only by deleted pages can remain in the file,
  unused. Deleted pages' content and annotations are always removed.
- Drag-to-reorder uses HTML5 drag and drop, which many touch browsers don't
  support. The Move buttons work everywhere.
- Each signature is picked from a file every time. There's no saved
  signature to reuse yet.
- No undo yet. The original file is never changed, so you can always start
  over.
