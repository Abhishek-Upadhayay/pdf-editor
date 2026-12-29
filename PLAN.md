# PDF Editor V1: Plan

## Goal

A browser-based PDF editor that runs entirely on the user's device. V1 scope:
open a file, view pages, reorder, rotate, delete, merge, add text, add
signature images, download.

## Constraints

- **Client-side only.** No backend, no uploads, no third-party requests at
  runtime. PDF.js assets (worker, CMaps, standard fonts, wasm decoders) are
  served from the app's own origin. The production build ships a Content
  Security Policy with `connect-src 'self'` so the page cannot send document
  data anywhere else.
- **Libraries:** PDF.js (`pdfjs-dist` 6.5) for parsing and rendering, pdf-lib
  1.17.1 for writing the output file.

## Stack

- Vanilla JavaScript (ES modules) and Vite. A framework adds little here:
  most of the UI is canvases and a small, positioned overlay layer.
- Vitest for unit tests. Tests run in Node and use PDF.js to read exported
  files back, checking page order, rotation, and where text was drawn.
- Browser checks with Playwright for each feature.

## Architecture

```
index.html, src/styles.css
src/main.js          wires everything together; toolbar and keyboard
src/store.js         tiny observable store (state, setState, subscribe)
src/model.js         pure page and annotation operations (unit-tested)
src/geometry.js      coordinate helpers (unit-tested)
src/pdf/pdfjs.js     PDF.js setup: worker, same-origin asset URLs
src/pdf/loader.js    read file, validate, load with PDF.js and pdf-lib
src/pdf/export.js    build the output PDF with pdf-lib (unit-tested)
src/pdf/hygiene.js   remove references to pages that are not in the output
src/ui/thumbnails.js sidebar: lazy thumbnails, drag-and-drop reorder
src/ui/viewer.js     main page view: render, zoom, annotation overlay
src/ui/annotations.js text and image elements: select, drag, resize, edit
src/ui/toast.js      status and error messages (aria-live)
```

### Document model

Source files never change. Edits are a list of pages that point back into
the sources:

```js
sources: Map<id, { id, name, bytes, pdfjsDoc, pdflibDoc }>
pages: [{ id, sourceId, sourceIndex, rotation, width, height, annotations: [] }]
annotation (text):  { id, type: 'text',  x, y, rotation, text, fontSize, color }
annotation (image): { id, type: 'image', x, y, rotation, width, height, imageId }
images: Map<id, { id, bytes (PNG), url, width, height }>
```

- Reorder, rotate, delete and merge only change `pages`.
- `rotation` is the page's absolute /Rotate (0, 90, 180 or 270), starting at
  the value PDF.js reports for the source page.
- Updates are immutable, so the UI can tell what changed by reference and
  re-renders only those canvases.

### Coordinates

Annotations are stored in PDF user space (points) of the unrotated page:
`(x, y)` is the box's top-left corner, `rotation` is counterclockwise degrees.

- A new annotation gets `rotation` equal to the page's current rotation, so it
  appears upright on screen.
- If the page is rotated later, the annotation turns with it, as if stamped
  on the page.
- Screen and PDF positions are converted with PDF.js
  `viewport.convertToViewportPoint` and `convertToPdfPoint`. These handle
  scale, rotation and crop-box offsets.
- On export, pdf-lib draws at the bottom-left corner (images) or the baseline
  (text). Both come from the top-left corner and the rotation.
- On screen, text uses Liberation Sans (bundled with PDF.js and matching
  Helvetica's metrics). The export uses pdf-lib's standard Helvetica. The
  app measures the CSS baseline at startup so exported text lands where it
  appeared on screen.

### Export pipeline

1. Create a new document. For each source, call `copyPages` once with the
   pages it contributes.
2. Add the pages in model order, set /Rotate, and draw text (Helvetica,
   embedded once) and images (each PNG embedded once, reused).
3. **Hygiene:** pdf-lib follows links and annotation back-references, so a
   deleted page can end up inside the output file. Before copying, tag each
   source page. After copying:
   - Point references to stray page copies at the matching output page, or
     at `null` if that page was deleted. Internal links between kept pages
     keep working.
   - Drop every object that the document no longer references.
4. Save and download as `<name>-edited.pdf`.

## Build order

The download step comes second, so every later feature is checked through a
full round trip.

| # | Feature | Done when |
|---|---------|-----------|
| 0 | Scaffold | Vite dev server and build work; PDF.js assets are served from the app's origin; tests run |
| 1 | Open and view | Open by button or drag-and-drop. Lazy thumbnails, main view with fit-width, zoom and page navigation. Clear errors for non-PDF, corrupt and encrypted files |
| 2 | Download | Exported file has the same pages. Leaving the page with unsaved changes asks for confirmation |
| 3 | Reorder | Drag thumbnails, or use Move earlier/later. Output order matches |
| 4 | Rotate | Rotate left/right shows in the thumbnail and main view. Output /Rotate = original + user rotation |
| 5 | Delete | The current page is removed and the last page can't be deleted. The deleted page's content is not anywhere in the output bytes |
| 6 | Merge | Add PDF appends pages, and dropping files onto an open document does the same. Output mixes sources in model order |
| 7 | Add text | Add, edit, move (drag or arrow keys), set size and color, delete. Exported text matches screen position on rotated and cropped pages |
| 8 | Signature images | PNG, JPEG or WebP is converted to PNG and placed. Move, resize with the aspect ratio kept, delete. Exported at the same position |
| 9 | Wrap-up | README, production build, CSP check, full browser pass |

Each step: implement, add unit tests, check in a real browser, commit.

**Status:** all steps done. Each step is its own commit (`git log`).

### What changed from the plan while building

- Thumbnails became an ARIA listbox of draggable items instead of buttons,
  because Firefox doesn't start a drag from a `<button>`.
- PDF.js 6 removed `PDFDocumentProxy.destroy()`. Documents are closed with
  `loadingTask.destroy()`.
- pdf-lib's error classes can't be identified (its ES5 build makes them all
  plain `Error`s). Encrypted files are detected through `isEncrypted`
  instead.
- On screen, text is rendered without kerning or ligatures. Otherwise its
  width differs from pdf-lib's output by a few pixels per line.
- Browser tests use Playwright's own test runner. The sandbox can't keep a
  dev server running between commands.

## Known V1 limitations (documented in the README)

- Encrypted or password-protected PDFs are rejected. pdf-lib can't write
  them back.
- These are not carried over to the output:
  - bookmarks (outlines)
  - document-level form data; form fields still render but are flattened
    in effect
  - named destinations
  - document metadata
- Text uses the standard Helvetica font, which covers WinAnsi (Latin-1 and
  common symbols) only. Other characters export as `?`, and the app warns
  when this happens.
- Some PDFs share one resource dictionary across all pages. For those,
  images or fonts used only by a deleted page may remain in the file,
  unused. Page content streams and annotations of deleted pages are always
  removed.
- Reordering by drag-and-drop uses HTML5 drag events, which many touch
  browsers don't support. The Move earlier/later buttons work everywhere.

## V1.1: Edit existing text

Added after V1 at the user's request.

- **Erase, then replace.** Clicking existing text creates a replacement text
  box that remembers the region it replaces. On export (and for the
  on-screen preview), the characters in that region are removed from the
  content stream and the replacement is drawn in their place.
- **Removal is exact.** The content stream is parsed with byte offsets. Text
  operators are interpreted with full text state, so every glyph's position
  and bytes are known. Removed glyphs become TJ offsets of the same width,
  so every other character stays put. Unchanged bytes are copied as they
  were.
- **Forms are copied, not changed.** Text inside a form XObject is edited
  in a copy, under a new name, used only by the one `Do` that showed it.
- **Fonts.** Replacements use the closest standard font (by name and
  descriptor flags). On screen they're shown in Liberation Sans, Tinos or
  Cousine, which have the same widths as Helvetica, Times and Courier.
- **Honest refusals.** Invisible (OCR) text, clipping text, vertical text and
  unreadable fonts aren't editable, and the app says why.

## V1.2: Edit text in images

Added after V1.1 at the user's request: text that is part of an image
(scans, photos, screenshots) can be changed too.

- **Reading:** Tesseract.js OCR in a Web Worker, served from the app's
  origin; only the LSTM engine and English data. Images are drawn alone with
  PDF.js at their own resolution and turned to how they appear on screen,
  so OCR reads them upright.
- **Editing:** a replacement text box remembers the image draw (by its path
  of operations) and the box to clean. Text found in images and invisible
  scan text layers both use it; for the latter, the invisible words are
  erased too, so search finds the new ones.
- **Writing:** the boxes are painted over with their surroundings, the image
  is saved again, and the page draws the new copy under a new name. The
  original leaves the file unless another page still draws it.

## Candidates for V2

Undo and redo, multi-page selection, click-to-place text, more fonts (a
Unicode font through fontkit), reusing a PDF's own embedded font for edited
text when it has the needed glyphs, editing a paragraph as one block,
drawn signatures, signature background removal, page duplication, blank
pages, insert at position.
