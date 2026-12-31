# PDF Editor

A PDF editor that runs entirely in the browser. Open a PDF, reorder,
rotate and delete pages, merge in other PDFs, change the text that's
already in it (including text in scanned pages and other images, in over
100 languages), add text in any script and signature images, and download
the result. Hindi can be typed in English letters ("Hinglish"): *namaste*
becomes नमस्ते. Files never leave the device: there is no server-side
processing, and the production build's Content Security Policy blocks
requests to any other origin.

Built with [PDF.js](https://mozilla.github.io/pdf.js/) (viewing),
[pdf-lib](https://pdf-lib.js.org/) (writing) and
[Tesseract.js](https://tesseract.projectnaptha.com/) (reading text in
images), vanilla JavaScript and Vite. See [PLAN.md](PLAN.md) for the design.

## Features

| Feature | How |
|---|---|
| Open | **Open**, or drop PDF files onto the page. Several files open as one document. |
| View | Pages on the left, the current page in the middle, details of the page and of the selected item on the right. **Fit width**, zoom in or out, Page Up/Down. |
| Reorder | Drag thumbnails, or use **Move page earlier/later** (↑ ↓). |
| Rotate | **Rotate left/right** (⟲ ⟳). Pages that were already rotated in the file stay correct. |
| Delete | **Delete page** (trash icon). The last page can't be deleted. |
| Merge | **Add PDF**, or drop files onto an open document. Pages are added at the end. |
| Edit existing text | Turn on **Edit text**, click any text in the PDF and type, in any language. The original characters are removed from the file, not covered up. **Restore original** undoes an edit. |
| Edit text in images | Turn on **Edit text** on a scanned page (or any page whose text is a picture): the app reads its text right away (OCR, on this device). Click a line and type. The old words are taken out of the picture and the new ones are written as real, searchable text. Each table cell is a line of its own, and pages scanned sideways (a landscape table on an upright page) are read the right way up. **Page text** on the right says when the page is ready. Its **Options** has **Prepare page again**, for example after choosing the document's language. Scanned pages that already have a text layer are edited through it. |
| Keeps the original look | A changed line looks like the text around it: same size, color, baseline and width. In scans and other images, the app sees whether the print is sans, serif or monospaced, bold or italic, and uses the closest of its fonts, as wide as the print. Lines of a justified paragraph still reach both margins; other lines keep their word gaps. |
| Languages in images | 119 languages, such as Hindi, Marathi, Bengali, Tamil, Telugu, Urdu, Arabic, Chinese, Japanese, Russian and Spanish. **Document language** (in **Page text**, under **Options**) is **Automatic**, or pick up to three. The choice is remembered. |
| Add text | **Add text**, then type in any script: Hindi, Arabic, Chinese, and so on. Set font (Sans, Serif, Mono), bold, italic, size and color on the right. Double-click (or Enter) to edit again. |
| Hindi in English letters | Type Hindi words the way you'd text them, such as *mera naam*, and each becomes Hindi (मेरा नाम) when you press Space, Enter or punctuation. While you type, the likely Hindi spellings show under the text box: **↑ ↓** or a click picks another one, **Esc** keeps the English letters, and **Ctrl+Z** undoes a change. Words in capitals (EWS, NIC) and digits stay as typed. It's on by itself when the text you edit is Hindi, such as a line of a Hindi scan. **Type Hindi in English letters** on the right turns it on or off, and the choice is remembered. |
| Signature | **Add signature** and pick an image (PNG, JPEG, WebP, …). Drag the corner handle to resize. |
| Download | **Download** saves `<name>-edited.pdf`, without any scripts the original had (see [Security](#security)). |
| Light and dark | The moon (or sun) at the top switches between the light and dark themes. It follows your system until you choose, and the choice is remembered. Pages always stay white, as printed. |

Text and signatures can be dragged, or moved with the arrow keys (1 pt; Shift: 10 pt).
Delete removes the selected item, Escape deselects it, and **+** / **−** resize a signature.

When you edit existing text, the new text gets the original's position,
size and color, and is drawn as wide as the original font drew it. Latin
text is written in the closest standard PDF font (Helvetica, Times or
Courier, with bold and italic). Other scripts are written in a
[Noto](https://fonts.google.com/noto) font for that script, embedded in
the file with only the characters used. Deleting edited text
deletes it from the PDF. While **Edit text** is on, deleted text shows
struck through, so you can select it and restore it.

Right-to-left text (Arabic, Urdu, Persian, Hebrew) is typed and saved
right to left, and can be mixed with left-to-right words and numbers.

Leaving the page or opening another file with edits that haven't been
downloaded asks for confirmation first.

The interface moves only to show what's happening. A document's parts
slide in as it opens. While a scanned page is prepared for editing, a
scanner's light sweeps down it, and when it's ready its text lights up
from top to bottom. Download shows a check once the file is saved.
Messages slide in and out, and stay while you point at them. With the
system's *reduce motion* setting on, nothing moves.

Each tool has its own color, and messages are colored by kind: blue for
information, green when something is done, amber for a warning, red for
an error.

## Getting started

Requires Node.js 22.13 or later.

```sh
npm install
npm run dev       # http://localhost:5173
npm run build     # static site in dist/
npm run preview   # serve dist/ locally
```

`npm run dev` and `npm run build` first run `scripts/prepare-assets.mjs`.
It copies the PDF.js runtime files (CMaps, standard fonts, wasm image
decoders) and the OCR engine from `node_modules` into `public/`, so the
app serves them from its own origin.

The first run also downloads the OCR data for every language, the fonts
and two Hindi word lists: 245 MB from cdn.jsdelivr.net, once. Each file is checked
against its size and SHA-256 in `scripts/assets.lock.json` before it's
used. The files stay in `public/` (not committed to git), and the app never
fetches anything from a CDN while it runs. If a download fails, the editor
still works: OCR offers the languages that are there.

| Environment variable | Effect |
|---|---|
| `PDF_EDITOR_OCR_LANGUAGES=hin,ben` | Only these OCR languages: others aren't downloaded, and are removed from `public/` if they were, so the build ships only these. English and script detection are always included. Codes are listed in `src/ocr/languages.js`. |
| `PDF_EDITOR_OFFLINE=1` | Download nothing; use the files that are already there. |
| `PDF_EDITOR_ASSET_MIRROR=https://…` | Download from a mirror of `https://cdn.jsdelivr.net/npm`. |

`node scripts/make-fixtures.mjs` writes sample PDFs (including scanned
pages in English, Hindi and Arabic) and a signature image to `fixtures/`
for trying the editor by hand.

## Tests

```sh
npm test                                # unit tests (Vitest, Node)
npx playwright install chromium         # once
npm run test:e2e                        # browser tests against the dev server
E2E_TARGET=preview npm run test:e2e     # browser tests against the production build
```

The unit tests for other scripts use the downloaded fonts. On a fresh
clone, run `npm run prepare-assets` (or `npm run dev` once) first;
otherwise those tests are skipped.

- Unit tests cover the page model, coordinate math, text handling, reading
  content streams, finding and erasing existing text, text layout and
  fonts, matching the look of text, and the export. Exported files are read back with PDF.js to check
  page order, rotation, and where text and images were drawn.
- Text in 16 languages (Hindi, Bengali, Tamil, Telugu, Gujarati, Punjabi,
  Russian, Greek, Vietnamese, Chinese, Japanese, Korean, Thai, Arabic, Urdu
  and Hebrew) is written to a PDF and read back as the same words.
- Matching the look of a scan, on drawn and blurred lines: sans, serif and
  monospaced print, bold, italic and bold Hindi are told apart, print 10%
  wider or 8% narrower than the font is measured as such, and justified
  lines are found by their wide gaps or, when spread by only 0.05 em, by
  ending where the other lines do, on a page tilted 3°.
- Hinglish typing: 137 typed words from an office letter and everyday
  speech (`test/fixtures/hinglish-words.txt`) give the right Hindi word
  first at least 95% of the time (now 98.5%), and among the first five
  at least 99% (now 100%).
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
  - On a phone scan of a dense, justified Hindi letter, nearly every line
    is read exactly, as soon as **Edit text** is on. A line in the middle
    of a paragraph can be changed: the new text has the old line's size
    (within 5%) and baseline, and the lines above and below stay whole.
  - On a table scanned sideways, every cell is its own line. A changed cell
    is written running down the page like the rest, and the cell's borders
    stay in the picture.
  - A scanned Hindi invoice is read with the language on **Automatic** (as
    Hindi and English, digits included), and the edited line is saved as
    Hindi text exactly as typed.
  - Scans keep their look: changed lines of a serif report are bold,
    regular and italic where the print is, and start where the old words
    did. In the justified Hindi letter, the bold subject line (spread by
    only 0.1 em per gap) and a paragraph line still end at the right
    margin once changed. Until the page is drawn again, the old line is covered with
    the paper's color, so the old and the new text never show on top of
    each other.
  - Text in a font the editor lacks (a narrow "Calibri") keeps its width
    on screen and in the PDF.
  - Hindi, Arabic and Chinese typed into the editor are searchable text in
    the downloaded file.
  - Hinglish typing in a line of a Hindi scan: words become Hindi on Space
    and punctuation, capitals and Esc keep English, ↑ ↓ and clicks pick
    other spellings, Ctrl+Z brings the English letters back, and words
    typed while the word list loads are converted once it has. Its switch
    is off for English text until turned on, and remembered.
  - Animations play where they should and end. Nothing keeps moving once
    a page is ready. Thumbnails slide in once, not again when moved.
    Editable text lights up when **Edit text** is turned on, not on zoom.
    A message you point at stays. With reduced motion, every animation
    ends at once.
  - Security, on the production build:
    - the page and its workers come with the security headers
    - Trusted Types refuse HTML strings and scripts from other origins
    - PDF.js keeps its own worker
    - a PDF full of scripts opens without running any and is saved
      without them
    - a 100-megapixel image in a 25 KB file is refused before it's decoded
  - Themes: the system's theme shows until you choose, the choice is
    remembered, and pages stay white in the dark theme.
  - OCR makes no requests to other origins and causes no CSP violations.
  - A full session makes no requests to other origins and causes no CSP
    violations.

## Deploying

`dist/` is a static site; host it anywhere. It's about 270 MB: 204 MB of
OCR language data, 43 MB of fonts and 14 MB of OCR engine (three builds for
different browsers). A browser downloads only what it uses, the first time
it needs it, and keeps it:

- the OCR engine, about 5 MB, and 4.3 MB of script-detection data for
  the **Automatic** document language
- the data for each language it reads, 0.3 to 5.7 MB (Hindi: 1.4 MB,
  English: 3 MB)
- the font for each script on screen, up to 1.2 MB, or 6 to 11 MB for
  Chinese, Japanese and Korean

To ship fewer languages, build with `PDF_EDITOR_OCR_LANGUAGES`.

- Send the security headers. The build writes them to `dist/_headers`
  (Netlify and Cloudflare Pages read that file), and `npm run preview`
  sends them. [SECURITY.md](SECURITY.md) lists them, with an nginx
  example. The Content Security Policy is also in the page, but only the
  header covers the PDF.js and OCR workers and stops other sites from
  framing the app.
- Serve `.mjs` files as `text/javascript`. Some older servers don't.
- For a sub-path, build with `npx vite build --base=/your/path/`.

## Security

- **Your files stay on your device.** Nothing is uploaded, and the Content
  Security Policy blocks connections to any other site.
- **Files can't run code.** The editor never runs a PDF's JavaScript or
  follows its links. Text from files is only ever shown as text. The
  production build also requires Trusted Types, so the browser refuses any
  HTML string and any script from another origin.
- **Saved files are clean.** Downloads carry none of the original's
  scripts, open actions, or links that start programs, send data or open
  other files. Links to pages and to web and mail addresses stay.
- **Hostile files can't exhaust the tab.** PDFs over 300 MB, and signature
  images over 50 megapixels, are refused before they're read.
- **The app can't be framed by other sites** (clickjacking), once it's
  served with its headers.

[SECURITY.md](SECURITY.md) has the details and how to report a problem.

## How it works

- **Model.** Source files are never modified. The document is a list of
  pages that point into the sources, each with a rotation and annotations.
  See `src/model.js`.
- **Coordinates.** Annotations are stored in PDF points on the unrotated
  page, so they turn with the page when it's rotated. PDF.js viewports
  convert between screen and PDF coordinates, which also handles crop boxes.
  See `src/geometry.js`.
- **Text matches the screen.** On screen, Latin text uses Arimo, Tinos and
  Cousine, which have the same character widths as Helvetica, Times and
  Courier. The app measures where the browser puts the baseline, and the
  export draws each line at exactly that baseline. Kerning is off on screen
  because the standard PDF fonts aren't kerned.
- **Any script.** Each character is drawn with the first font of the text
  style that has it: the Latin font, then a Noto font per script
  (`src/text/catalog.js`). The browser gets the same fonts, each limited to
  its characters with `unicode-range`, so it downloads only the ones a page
  needs (`src/ui/fonts.js`). For the PDF, the app shapes text with fontkit
  (Indic conjuncts and vowel signs, Arabic joining) and orders
  right-to-left runs with bidi-js (`src/text/layout.js`). Characters the
  standard fonts draw at the same width as the screen font are written in
  those. Everything else goes into a subset font the app embeds itself
  (`src/pdf/font-embedder.js`). Its ToUnicode map gives each glyph the
  characters it stands for, so copying or searching the PDF returns the
  text as typed.
- **Editing existing text.** The app reads the page's content stream itself
  (`src/pdf/content-stream.js`) and works out where every character is drawn
  (`src/pdf/text-layout.js`): text matrices, spacing, font widths, and text
  inside form XObjects. To edit a line, it removes exactly those characters
  and puts a TJ offset of the same width in their place, so nothing else on
  the page moves (`src/pdf/edit-text.js`). Text inside a shared form, such as
  a letterhead, is changed in a copy used only by that page. Pages with
  edits are shown from a copy made the same way as the download, so the
  screen shows what the file will contain (`src/pdf/preview.js`).
- **Reading text in images.** OCR uses Tesseract.js (`src/ui/ocr.js`). An
  image is decoded by drawing it alone with PDF.js, so every image format a
  PDF can hold works (`src/ui/image-pixels.js`). Scans below 300 dpi are
  enlarged to it, which reads small print better, and Tesseract analyses
  the page's layout (columns, headings, tables) instead of reading it as
  one block. Tesseract also says which way the text runs. A page whose text
  is sideways or upside down is turned upright, if the middle of the page
  reads better that way (`src/ocr/results.js`). Table rows come back as one
  line; they're split into cells at rules seen in the picture and at wide
  gaps. With the document language on **Automatic**, Tesseract first
  finds the scripts in the image, at two sizes. The app then reads the image with up to three likely sets of
  languages and with English alone, and keeps the reading with the most
  confidently read text. Each set is a detected script's language (or one
  of yours, from your last choice or your browser's languages) together
  with English, since most documents mix some in. Languages are passed to
  Tesseract right-to-left scripts first, then Latin, then others; in tests,
  that order kept digits and lines that other orders dropped
  (`src/ocr/languages.js`).
- **Editing text in images.** The new text's size comes from how far the
  line's ink reaches above its baseline in the picture, measured column by
  column. Tesseract's boxes can be loose, and on a tilted scan a long
  line's box is taller than its letters. To take the old words out, the
  app finds the ink that belongs to the line: pieces mostly inside its box.
  Those are replaced with paper picked from around them, grain and all. The
  tops and tails of the lines above and below, and rules such as table
  borders, stay. Then it saves a new copy of the image and draws that copy
  instead of the original, which then leaves the file
  (`src/pdf/image-text.js`).
- **Keeping the look.** For text in images, the app draws the words OCR
  read in each of its styles and compares each drawing with the picture
  of the word: its shape, and how heavy its strokes are, after blurring
  the drawing as much as the scan is blurred (`src/ocr/font-match.js`).
  The family (sans, serif, mono) is decided once per page from Latin
  words OCR is sure of; bold and italic per line. The ratio of the
  picture's word widths to the drawn ones narrows or widens the new text
  to match. A line is justified if its gaps are wider than the font's by
  0.12 em or more, or if it ends where at least three other lines end
  (compared square to the text, as scans are often tilted). A changed
  justified line has its spaces widened to span the old width; other
  lines keep the width of their gaps. For a PDF's own text, the widths
  come from the file (`src/text/match.js`). Until the page is drawn again
  without the old line, the new text box is filled with the paper's color
  around it.
- **Hinglish typing.** `src/hinglish/` turns a word typed in Latin letters
  into the Hindi words it most likely stands for, by P(word) × P(typed |
  word). P(word) comes from a list of 31,000 Hindi words with their
  frequencies (from wordfreq and film subtitles, built by
  `scripts/prepare-assets.mjs`), plus words of official letters it lacks.
  P(typed | word) comes from a model of how each sound is typed in its
  context: आ as "a" or "aa", a silent final schwa as nothing (कमल
  "kamal"), ं as "n" or "m". It was learned from 112,000 typings by native
  speakers in Google's Dakshina dataset (`scripts/train-hinglish.mjs`).
  Words are looked up by their consonants, so *namaste* and *namastey*
  find the same words. Words the list lacks, such as names, are spelled
  out sound by sound, ranked by a model of which sound sequences make
  Hindi words. On Dakshina sentences training never saw, the right word
  comes first for 88.7% of typed words and is among the first five for
  94.2% (`scripts/evaluate-hinglish.mjs`). The word list is about 0.7 MB
  and loads when Hinglish typing is first used.
- **Motion.** All animations are CSS (the Motion section of
  `src/styles.css`). They change only the opacity and transforms of the
  interface, never the page's content or the text boxes over it, whose
  screen positions the export matches. JavaScript only adds classes and
  waits for exits to finish (`src/ui/motion.js`). Loops run only while
  they mean something: a thumbnail shimmers while it's drawn and in view,
  and the scanner's light only while its page is prepared. With
  `prefers-reduced-motion`, animations end at once and loops are left
  out; spinners keep turning.
- **Themes.** Colors are custom properties in `src/styles.css`; the dark
  theme sets other values for them (`:root[data-theme='dark']`). The page
  stage and the text boxes don't use them, so pages look the same in both.
  A plain script, `public/theme.js`, picks the theme before anything is
  drawn (the saved choice, or the system's), so the wrong one never
  flashes; `src/ui/theme.js` does the switch.
- **Security.** See [SECURITY.md](SECURITY.md): the Content Security
  Policy and headers (`vite.config.js`), Trusted Types
  (`src/trusted-types.js`), removing active content from saved files
  (`removeActiveContent` in `src/pdf/hygiene.js`), and size limits.
- **Deleted pages are really gone.** pdf-lib's `copyPages` follows links and
  annotation back-references, so it can copy pages you deleted into the
  output without showing them. The export redirects those references to the
  matching kept page, or to nothing, and drops every unreferenced object
  before saving. See `src/pdf/hygiene.js`.

## Known limitations

- Encrypted or password-protected PDFs can't be opened. pdf-lib can't write
  them back.
- These aren't carried over to the output:
  - bookmarks (outlines)
  - document-level form data; fields still show their current appearance
  - named destinations
  - document metadata
- Characters none of the app's fonts has, such as emoji, are saved as "?".
  The app warns while you type and after downloading.
- Fonts in scripts other than Latin, Greek, Cyrillic and Hebrew:
  - They have no italic, so italic text in them stays upright.
  - Chinese, Japanese, Korean and Mongolian have no bold either.
  - Serif and Mono apply to Latin, Greek, Cyrillic and Hebrew only. Other
    scripts are always in Noto Sans (Tibetan in Noto Serif).
- Edited existing text is redrawn in one of the app's fonts, not the PDF's
  own embedded font. It's as wide as the original, but the letters can be
  shaped a little differently: text in Calibri, say, is drawn in a
  narrowed Arimo.
- Edited text doesn't reflow. A longer replacement can run into the text
  after it on the same line; you can move it or make it smaller.
- Some text can't be edited, and the app says why when you click it:
  - vertical text (some Chinese, Japanese and Korean documents)
  - fonts with encodings the editor can't read yet
- Text in images:
  - OCR reads printed text, not handwriting or stamps. Blurry or tiny text
    may not be found, and some words come out wrong; you can correct them
    when you edit the line. Vertical writing (top to bottom, as in some
    Chinese and Japanese) isn't read.
  - With the language on **Automatic**, each image is read up to four
    times, so it's slower than choosing the languages: a full page takes
    10 to 20 seconds in a fast browser. On short or unusual text it can
    pick the wrong language; choosing the languages fixes that.
  - The new text is in the closest of the app's fonts (sans, serif or
    mono; bold or italic), not the scan's own typeface. Only Latin text is
    matched as italic, and Chinese, Japanese and Korean have no bold. On a
    very blurry scan, the weight can be misjudged: change it with **B** on
    the right. A justified line is kept justified only while it's one
    line.
  - Scanned pages that come with their own text layer (searchable scans)
    are edited through it, and changed lines there are in the regular sans
    font: the print's style isn't matched on them yet.
  - At most three languages are read at a time.
  - On plain paper, taking out the old words leaves no trace. On a photo
    or a pattern, a patch can show.
  - The edited image is saved again (as JPEG at 92% quality if it was a
    JPEG, otherwise as PNG), so the file can get somewhat larger.
  - Images drawn at an angle, and images over 40 megapixels, aren't read.
- Hinglish typing picks each word on its own, without looking at the words
  around it. Where two Hindi words are typed alike, such as *ki* (की or
  कि), *hai* (है or हैं) and *kam* (कम or काम), the more common one comes
  first, and the other is in the list. English spellings of borrowed words
  ("school", "basic") work when they're common; others may come out
  spelled by sound.
- Text doesn't wrap. A long line can run past the page edge, where the PDF
  cuts it off.
- PDFs over 300 MB can't be opened, and signature images over 50
  megapixels can't be used.
- Downloads keep no scripts: form calculations and other JavaScript in the
  original are removed (forms are already flattened).
- Some PDFs share one resource dictionary across all pages. For those,
  images or fonts used only by deleted pages can remain in the file,
  unused. Deleted pages' content and annotations are always removed.
- Drag-to-reorder uses HTML5 drag and drop, which many touch browsers don't
  support. The Move buttons work everywhere.
- Each signature is picked from a file every time. There's no saved
  signature to reuse yet.
- No undo yet. The original file is never changed, so you can always start
  over.

## Licenses

The Hinglish typing data is under the Creative Commons
Attribution-ShareAlike 4.0 license: the typing model and the attested
spellings in `src/hinglish/` are derived from the
[Dakshina dataset](https://github.com/google-research-datasets/dakshina)
(Google Research), and the Hindi word list from
[wordfreq](https://github.com/rspeer/wordfreq) (Robyn Speer) and
[FrequencyWords](https://github.com/hermitdave/FrequencyWords) (Hermit Dave,
from OpenSubtitles). `scripts/prepare-assets.mjs` puts the word list's
license next to it, in `public/hinglish/LICENSE.txt`.

The fonts (Arimo, Tinos, Cousine and Noto) are under the SIL Open Font
License 1.1; `scripts/prepare-assets.mjs` puts each license next to the
fonts, in `public/fonts/licenses/`. The OCR language data and Tesseract.js
are under the Apache License 2.0.
