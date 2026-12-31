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
src/main.js              wires everything together; toolbar and keyboard
src/store.js             tiny observable store (state, setState, subscribe)
src/model.js             pure page and annotation operations (unit-tested)
src/geometry.js          coordinate helpers (unit-tested)
src/text.js              text styles: font families and names, screen fonts
src/text/catalog.js      which font draws each character (V1.3)
src/text/layout.js       shaping, bidi and line layout for the export (V1.3)
src/text/match.js        how wide to draw a replacement for a PDF's text (V1.6)
src/ocr/languages.js     OCR languages: names, order, defaults (V1.3)
src/ocr/results.js       OCR results: cells, scores, scale, turning (V1.4)
src/ocr/font-match.js    the editor style that text in a picture looks like (V1.6)
src/hinglish/            Hinglish to Hindi: sounds, typing model, dictionary (V1.5)
src/ui/hinglish-input.js Hinglish typing in text boxes, with suggestions (V1.5)
src/pdf/pdfjs.js         PDF.js setup: worker, same-origin asset URLs
src/pdf/loader.js        read file, validate, load with PDF.js and pdf-lib
src/pdf/export.js        build the output PDF with pdf-lib (unit-tested)
src/pdf/draw-text.js     write laid-out text in standard or embedded fonts (V1.3)
src/pdf/font-embedder.js subset Type0 fonts with a ToUnicode map (V1.3)
src/pdf/hygiene.js       remove references to pages that are not in the output
src/pdf/content-stream.js, text-layout.js, edit-text.js, page-edits.js,
  preview.js             reading and editing existing text (V1.1)
src/pdf/image-text.js    text in images: geometry and painting out (V1.2)
src/ui/thumbnails.js     sidebar: lazy thumbnails, drag-and-drop reorder
src/ui/viewer.js         main page view: render, zoom, annotation overlay
src/ui/annotations.js    text and image elements: select, drag, resize, edit
src/ui/existing-text.js  clickable outlines over existing text (V1.1)
src/ui/ocr.js            OCR with Tesseract.js (V1.2, languages in V1.3)
src/ui/ocr-panel.js      the "Page text" panel and language dialog (V1.3, V1.6)
src/ui/font-render.js    draws text in the editor's styles, for matching (V1.6)
src/ui/inspector.js      the right-hand panel: selection, page details (V1.3)
src/ui/fonts.js          registers the fonts with the browser (V1.3)
src/ui/toast.js          status and error messages (aria-live)
src/ui/motion.js         waits for CSS animations: exits, entrances (V1.7)
src/ui/theme.js          the light and dark themes and their switch (V1.8)
src/trusted-types.js     Trusted Types policy: own-origin scripts only (V1.8)
public/theme.js          picks the theme before the page is drawn (V1.8)
scripts/prepare-assets.mjs  copies and downloads the files served same-origin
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
  appeared on screen. (V1.3 changed the fonts; see below.)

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
  when this happens. (Lifted in V1.3.)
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
  Cousine, which have the same widths as Helvetica, Times and Courier
  (Arimo instead of Liberation Sans since V1.3).
- **Honest refusals.** Invisible (OCR) text, clipping text, vertical text and
  unreadable fonts aren't editable, and the app says why.

## V1.2: Edit text in images

Added after V1.1 at the user's request: text that is part of an image
(scans, photos, screenshots) can be changed too.

- **Reading:** Tesseract.js OCR in a Web Worker, served from the app's
  origin; only the LSTM engine and English data (V1.3 added the other
  languages and the full engine). Images are drawn alone with
  PDF.js at their own resolution and turned to how they appear on screen,
  so OCR reads them upright.
- **Editing:** a replacement text box remembers the image draw (by its path
  of operations) and the box to clean. Text found in images and invisible
  scan text layers both use it; for the latter, the invisible words are
  erased too, so search finds the new ones.
- **Writing:** the boxes are painted over with their surroundings, the image
  is saved again, and the page draws the new copy under a new name. The
  original leaves the file unless another page still draws it.

## V1.3: Any language, and a new interface

Added after V1.2 at the user's request: read text in images in any
language (Hindi, English or any other), write text in any script, and a
more professional interface.

- **Assets stay same-origin.** OCR data for 119 languages (200 MB) and
  fonts for the major scripts (43 MB) are too big for git.
  `scripts/prepare-assets.mjs` downloads them once, when the app is built or
  started, from pinned package versions on jsDelivr, and checks each file
  against its size and SHA-256 in `scripts/assets.lock.json`. Rejected:
  loading them from a CDN at runtime (breaks the privacy promise and the
  CSP), committing them, and English only. Vertical-text models (`*_vert`)
  are left out, because the editor doesn't handle vertical text.
- **Choosing languages.** On test scans, Tesseract's script detection (OSD)
  alone was unreliable: it called Hindi and Gujarati "Latin", and Chinese
  "Common". So **Detect automatically** uses it only to suggest candidates.
  It detects at two scales and builds up to three sets of languages: a
  detected script's language, or one of the user's (last choice, browser
  languages, region), each with English. It reads the image with each set
  and with English alone, and keeps the reading with the most confidently
  read characters; a later set has to beat the best by 2%. The user can
  instead pick up to three languages, saved in `localStorage`.
- **Language order matters.** Tesseract reads mixed text differently
  depending on the order: `eng+hin` kept digits that `hin+eng` lost, and
  `ara+eng` kept a line that `eng+ara` dropped. Languages are passed
  right-to-left scripts first, then Latin, then the rest.
- **Engine.** Only the full Tesseract builds (with the legacy engine) are
  shipped: they detect scripts, and some language models set parameters the
  LSTM-only builds don't know. The image's resolution is written into the
  PNG (pHYs chunk), because detection ignores `user_defined_dpi`.
- **Fonts.** Arimo, Tinos and Cousine replace Liberation Sans. They have the
  same widths as Helvetica, Times and Courier in all four styles, and cover
  Greek, Cyrillic and Hebrew too. Noto fonts cover the other scripts. A
  character is written in a standard PDF font only if it's in WinAnsi and
  its width matches the screen font's within 0.5 units; everything else is
  embedded. Symbols come before the large Chinese, Japanese and Korean fonts
  in the fallback order, so a check mark doesn't download a 10 MB font.
- **Own Type0 embedder.** pdf-lib's `embedFont` gives each glyph one fixed
  text, so text extracted from Indic scripts, where shaping reorders
  glyphs, came out wrong: "हिन्दी" read back as "िहन्दी".
  `src/pdf/font-embedder.js` gives each (glyph, text) pair its own CID, so
  the ToUnicode map is right.
- **Shaping and bidi.** fontkit shapes the text, with fixes for its Indic
  shapers and mark positioning (`src/text/fontkit.js`). bidi-js orders
  right-to-left runs, and text boxes use `dir="auto"`. Text goes first to
  glyphs that move the pen, because PDF.js skips the width of glyphs whose
  text is only marks. Glyphs left without text stand for a zero-width
  space; PDF.js drops a TJ move right after one, so a new TJ array starts
  there.
- **Interface.** An app bar, a toolbar grouped into Pages and Edit, three
  columns (pages, the page, an inspector), and a floating zoom bar. The
  inspector shows the selection's properties, the "Text in images" panel
  and page details. Element IDs and accessible names stayed the same, so
  the browser tests kept working.

## V1.4: Real scans

Added after V1.3, when a scanned Hindi government letter couldn't be
edited: a dense, fully justified letter photographed at about 150 dpi,
with tables printed landscape and scanned on upright pages. The tests now
have look-alike fixtures (`makeOfficeLetterScan`, `makeSidewaysTableScan`
in `test/image-fixtures.js`): soft focus, grain, a 0.35° tilt, JPEG.

- **Scanned pages are read when Edit text is turned on.** Before, the
  button to read them was easy to miss.
- **Page layout.** Tesseract.js runs Tesseract's API default, which reads
  the whole image as one block. On the table fixture that found only the
  title. Automatic layout (`tessedit_pageseg_mode` 3) finds every row and
  reads paragraphs at least as well.
- **300 dpi.** Scans below it are enlarged. On the letter fixture, the
  character error rate fell from 2.5% to 1.5%.
- **Sideways pages.** Tesseract's orientation detection was right in all
  24 cases tried (letter and table, four turns, two sizes), but with low
  confidence (1.5 to 6), so a turn is checked by reading the middle of the
  page both ways. Tesseract also reads sideways text by itself, as tall
  "vertical" lines the editor can't place; those are left out of the
  scores and results, and vertical-text detection is switched off.
- **Cells.** A table row comes back as one line. It's split at gaps over
  twice the height of its words (justified paragraphs stay under 1.2), at
  "|" read for rules, and where the picture has a rule, since Tesseract
  also reads rules as "." or not at all. Zero-width dots it adds next to
  rules are dropped.
- **Sizes from the ink.** Tesseract's word boxes were up to 30% taller than
  the ink in table cells, which made the new text too big. The ink above
  the baseline is measured column by column, within the box straightened
  for the tilt. Marks below the line are often too faint to measure, so
  outside Chinese, Japanese and Korean the height above the baseline sets
  the size.
- **Erasing.** Filling the box from its edges smeared the lines above and
  below into it in a dense paragraph. Now only the line's own ink goes:
  pieces of ink mostly inside its box, or the part inside the box of ink
  that runs on beyond it. Rules (long runs across the line, or along it
  outside its band) stay. Erased pixels are replaced with paper picked at
  random from around the line, so the grain carries on.
- **Colour.** The text colour comes from the darkest 6% of the line's
  pixels instead of 15%, the cores of the strokes; blurred edges made it
  too light.

## V1.5: Typing Hindi in English letters

Added after V1.4 at the user's request: while editing Hindi text, words
typed in English letters ("Hinglish", as on a phone) become Hindi.

- **Offline.** Online transliteration (Google Input Tools and similar)
  would send what's typed to a server, against the privacy promise and the
  CSP. So the app has its own engine. Rejected: a rule table (ITRANS-like),
  which can't tell कम from काम or know that "accha" is अच्छा; and the
  IndicXlit neural model through ONNX, which is better on rare words but
  means a 48 MB model and a 10 MB runtime.
- **Noisy channel.** Score = log P(typed | word) + 1.3 × log P(word).
  P(typed | word) splits the word into sounds (`src/hinglish/devanagari.js`)
  and sums over the ways the typed letters can be shared among them
  (forward algorithm, `channel.js`). Each sound's spellings depend on its
  context: a schwa at the end ("kamal"), one Hindi drops between syllables
  (Ohala's rule, right to left: समझना "samajhna"), a doubled consonant
  ("accha"), a glide between vowels (आए "aaye"), a nasal before p/b/m.
- **Learned, not guessed.** The spelling probabilities come from
  expectation maximization over 112,000 typings by native speakers in the
  Dakshina dataset: its lexicon and the development half of its romanized
  sentences (`scripts/train-hinglish.mjs`). They explain 92% of the
  typings; the rest are mostly English spellings ("delhi"). Those typed
  at least twice are kept in `attested.tsv` (6,901 of them).
- **Dictionary.** 31,000 words from wordfreq (Wikipedia, web, Twitter,
  Reddit) and film subtitles, mixed 3:1, downloaded and checked like the
  other assets and built into `public/hinglish/hi-words.tsv`. Spellings
  without a nasal sign that are a third as common as the one with it
  (नही, दोनो) count as its misspellings. 61 words of official letters it
  lacks (अधियाचन, पत्रांक) are added. Words are found by their consonants
  ("NMST" for नमस्ते); vowels, h, y, v and w are left out, with variants
  for English spellings (soft c and g, "tch", "sch", "tion").
- **Unknown words** are spelled out sound by sound (beam search), ranked
  by a 4-gram model of sounds learned from the dictionary, and scored like
  dictionary words with P(word) = 5% × P(sounds).
- **Accuracy** on the Dakshina test sentences, which training never saw:
  the right word first for 88.7% of typed words, among the first five for
  94.2% (spelling variants such as ँ/ं accepted; 86.7% and 93.7% without).
  Words the dictionary has: 92.3% first. The biggest misses need context
  (की/कि, है/हैं), which a single-word model can't give.
- **Typing.** Conversion uses `execCommand('insertText')`, so the browser's
  Ctrl+Z undoes it. Space and punctuation convert and then type
  themselves; Enter and Tab only convert. Words finished before the word
  list loads are converted when it has, also after editing ends.

## V1.6: Keeping the original look

Added after V1.5 at the user's request: a changed line should look like
the text it replaces, so an edit can't be spotted. And the interface
should say what is happening in plain words ("Ready to edit"), not how
("Found 23 lines in Hindi and English").

- **Fonts.** The match is one of the editor's own fonts: Arimo, Tinos and
  Cousine (the widths of Helvetica, Times and Courier), and Noto for other
  scripts. Rejected: the PDF's own embedded fonts, which are usually
  subsets without the new letters (a V2 candidate); font identification
  services, which would send the page away; a large font library, at
  hundreds of MB.
- **Scans: style by comparison.** `src/ocr/font-match.js` draws the words
  OCR read in each candidate style (`src/ui/font-render.js`, a canvas with
  the editor's fonts) and compares each drawing with the picture of the
  word: correlation on a 24-row grid, less 0.5 × |log of the ratio of
  their ink|. Drawings are first blurred as much as the picture is (the
  best of four blurs), or every soft scan looks bolder than its print.
- **Family per page, weight and slant per line.** Documents rarely mix
  families, a short word says little, and headings and names are often
  bold. The family comes from up to 16 longer Latin words that OCR is sure
  of (confidence 80 or more), in lines that are mostly Latin: on a Hindi
  page, a Hindi word misread as "Red" had made the whole page serif. Pages
  without such words stay sans. Italic is tried only on Latin lines. A
  style must beat the plain one by 0.006.
- **Width.** The median ratio of the picture's word widths to the drawn
  ones gives `scaleX` (0.85 to 1.15; within 2% counts as 1). Lines under 8
  characters take the page's ratio. On screen it's a CSS transform; in the
  PDF, part of the text matrix.
- **Spacing.** A line is justified if its gaps are over 0.12 em wider than
  the font's, or if it ends where at least 3 other lines of several words
  end, compared square to the text (the page's skew comes from the
  baselines). Justified lines get `fitWidth`, the width they span: a
  changed line's spaces are widened, or narrowed by up to 0.05 em, to span
  it, if its text fills at least 70% of it. Other lines get `wordSpacing`,
  how much wider than the font's their gaps are (−0.15 to 0.4 em), so the
  words that don't change stay where they were. The letter fixture's
  subject line is spread by 0.1 em per gap, under the threshold: the
  margin rule is what finds it.
- **Existing PDF text.** `src/text/match.js` compares how wide the PDF
  draws the characters (spaces and spacing left out) with the editor
  font, for `scaleX`. A line is justified if its gaps are over 0.03 em
  wider than its own font's spaces, or, in PDFs that place words apart
  without space characters, 0.12 em wider than the editor font's.
- **No double text.** Until the page is drawn again without the old line,
  the new text box is filled with the paper colour around it (the median
  of a ring of pixels just outside the box). Before, the old and the new
  text showed on top of each other for a moment (about 0.4 s on the
  letter).
- **Interface.** "Text in images" became "Page text", shown only on pages
  whose text is part of a picture. It says "Preparing page for editing…",
  then "Ready to edit. Click any text on the page to change it." The
  language choice moved under Options, as "Document language:
  Automatic", with "Prepare page again". Success toasts are gone, and all
  editable text has the same outline. Kept: the language choice, which
  some documents still need.
- **Accuracy.** On drawn scans of 12 styles at 3 sizes and bold Hindi, the
  style was right in 42 of 42 at 0.6 px blur, 41 at 1.0 px and about 37
  at 1.4 px.

## V1.7: Motion

Added after V1.6 at the user's request: animations that make the
interface attractive while keeping it professional, in the frontend only.

- **Quiet and purposeful.** Animations show a change of state, progress
  or arrival, nothing else. They take 140 to 420 ms (700 ms for the
  welcome card), ease out, and travel 4 to 16 px. Only small things
  (badges, icons, the check) overshoot.
- **What moves.**
  - The welcome card rises in, then its parts, one after another. Two soft
    lights drift behind it, over a faint dot grid.
  - Opening a file: the sidebar and inspector slide in, thumbnails rise in
    one after another, and the page fades in.
  - Preparing a scan: a scanner's light sweeps down the page and the
    progress bar shimmers. When it's ready, a check pops in and the
    editable lines light up from top to bottom.
  - Small things: toasts with a timer line that pauses on hover, the
    drop overlay, the dialog, Options, the Hinglish suggestions, button
    presses, and Download's spinner and check.
- **Never on the page's content.** The canvas only fades. Text boxes and
  the outlines over existing text never move or fade, since the export
  matches their screen positions and the WYSIWYG tests find their ink in
  screenshots. The outlines' reveal changes only their colors.
- **CSS only.** JavaScript adds classes and waits for exits to end
  (`src/ui/motion.js`). Custom properties are set with
  `style.setProperty`, which the CSP (`style-src 'self'`) allows, unlike
  inline style attributes. Rejected: an animation library (weight, for
  what CSS does), and sliding the canvas on page turns, which would part
  it for a moment from the outlines and text boxes drawn over it.
- **Loops stop.** Nothing loops at rest. A thumbnail shimmers only while
  it's in view and not drawn yet; the download spinner turns only while
  busy. A test checks that no endless animation is running once a page is
  ready.
- **Reduced motion.** With `prefers-reduced-motion`, animations and
  transitions take 1 ms and decorative loops are left out. Spinners keep
  turning, as they say that work is going on.

## V1.8: Color, a dark theme, and security

Added after V1.7 at the user's request: more color while staying
professional, a dark theme, and a security review.

### Color and themes

- **Brand.** A blue-to-violet gradient (#3b6cf6 → #6a4ff0 → #9d4ef2) on
  the logo, a line along the top bar, main buttons, the current page's
  ring, the progress bar, the scanner light and the welcome card's icon
  and heading. Kept off text boxes and the page.
- **A color per tool**, on its icon: Add PDF green, rotate amber, move
  sky, Edit text blue, Add text teal, signature violet (delete turns red
  on hover only). Hover and "on" states are tints of the same color
  (`color-mix`). Messages are colored by kind, with an icon: information
  blue, done green, warning amber, error red.
- **Dark theme.** Every interface color is a custom property;
  `:root[data-theme='dark']` sets the dark values, and `color-scheme`
  turns native controls dark. Pages, text boxes and the outlines over
  existing text keep their light colors: they're on paper.
- **No flash.** A plain, blocking script (`public/theme.js`, relative URL
  so any base path works) sets `data-theme` before the first paint: the
  saved choice, or else the system's. Inline scripts are out because of
  the CSP. Until a choice is made, the theme follows system changes.
  Switching eases colors over for 260 ms.

### Security review

Found and fixed:

- **Saved files kept active content** from the original pages:
  - actions on opening and closing a page (/AA)
  - form-field scripts
  - links that run JavaScript, launch programs, submit or import data,
    play media or open other files (GoToR and Launch to a network path
    can leak Windows credentials)
  - `file:` links

  `removeActiveContent()` drops them; links to pages and to web and mail
  addresses stay. Document-level scripts were already left behind, since
  the output gets a new catalog.
- **No clickjacking protection.** `frame-ancestors` can't be set in a
  `<meta>` tag. The header policy has `frame-ancestors 'none'`, plus
  `X-Frame-Options: DENY`.
- **Headers were only documented.** `vite.config.js` now defines them
  once:
  - `npm run preview` sends them, so the browser tests run under them,
    workers included.
  - The dev server sends all but the CSP.
  - The build writes `dist/_headers`.

  Added: nosniff, `Referrer-Policy`, a `Permissions-Policy` turning off
  unused features, COOP and CORP.
- **Trusted Types.** The page's policy requires them; the default policy
  approves no HTML and only same-origin script URLs. The two places that
  inserted fixed HTML strings now build elements. Trusted Types are kept
  out of the header policy: Tesseract's worker loads its engine with
  `importScripts()`, which they would block in the worker.
- **Memory exhaustion.**
  - PDFs over 300 MB are refused before they're read; a tab that runs out
    of memory loses all unsaved edits.
  - Signature images are checked for size (50 megapixels) after loading
    and before decoding. A 25 KB PNG of 100 megapixels decodes to 400 MB.
- **Download names.** Path separators, reserved punctuation, control
  characters and bidi controls ("invoice‮fdp.exe") become "_". Names
  are capped at 120 characters.

Checked and fine:
- no `eval` and no network requests to other origins
- text from files always set as text
- preferences parsed defensively
- PDF.js 6, which has no `eval`-based font path (the CVE-2024-4367 class),
  with XFA off
- `npm audit`: no known vulnerabilities
- no secrets in the repository
- asset downloads pinned by SHA-256

On GitHub, secret scanning and push protection were already on.
`SECURITY.md` says how to report a problem.

## Candidates for V2

Undo and redo, multi-page selection, click-to-place text, reusing a PDF's
own embedded font for edited text when it has the needed glyphs, editing a
paragraph as one block, vertical text, drawn signatures, signature
background removal, page duplication, blank pages, insert at position.
