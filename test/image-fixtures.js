// PDFs whose text is part of an image, like scans and photos of documents.
// The images are drawn with @napi-rs/canvas in Node.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GlobalFonts, createCanvas } from '@napi-rs/canvas';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

GlobalFonts.registerFromPath(
  fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)),
  'Fixture Sans',
);
// Fonts for other scripts come from public/fonts (scripts/prepare-assets.mjs).
for (const [file, family] of [['NotoSansDevanagari-Regular.ttf', 'Fixture Devanagari'], ['NotoSansArabic-Regular.ttf', 'Fixture Arabic']]) {
  const path = fileURLToPath(new URL(`../public/fonts/${file}`, import.meta.url));
  if (existsSync(path)) GlobalFonts.registerFromPath(path, family);
}

/** A letter page scanned at 150 dpi: 1275 × 1650 pixels. */
export const SCAN = { width: 1275, height: 1650, paper: '#fbfaf6', ink: '#1c1c1c' };

/** The lines on the scan: pixel position of each baseline start, size in px. */
export const SCAN_LINES = [
  { text: 'INVOICE 2024-117', x: 150, y: 300, size: 64 },
  { text: 'Total due: 1,250.00', x: 150, y: 600, size: 48 },
  { text: 'Thank you for your business', x: 150, y: 800, size: 40 },
];

/** A Hindi invoice, with English and digits mixed in, as Indian documents often are. */
export const HINDI_SCAN_LINES = [
  { text: 'चालान संख्या 117', x: 150, y: 300, size: 60 },
  { text: 'कुल देय राशि: 1,250 रुपये', x: 150, y: 600, size: 48 },
  { text: 'आपके व्यवसाय के लिए धन्यवाद', x: 150, y: 800, size: 42 },
];

/** An Arabic letter, right-aligned. */
export const ARABIC_SCAN_LINES = [
  { text: 'فاتورة رقم 117', x: 1125, y: 300, size: 60 },
  { text: 'المبلغ الإجمالي المستحق', x: 1125, y: 600, size: 48 },
];

const FONT_FOR = { latin: '"Fixture Sans"', hindi: '"Fixture Sans", "Fixture Devanagari"', arabic: '"Fixture Arabic"' };

/**
 * The scan as PNG (lossless) or JPEG (as most scanners and phones save).
 * @param {{ format?: 'png' | 'jpeg', lines?: object[], script?: 'latin' | 'hindi' | 'arabic' }} [options]
 */
export function makeScanImage({ format = 'png', lines = SCAN_LINES, script = 'latin' } = {}) {
  const canvas = createCanvas(SCAN.width, SCAN.height);
  const context = canvas.getContext('2d');
  context.fillStyle = SCAN.paper;
  context.fillRect(0, 0, SCAN.width, SCAN.height);
  context.fillStyle = SCAN.ink;
  const rtl = script === 'arabic';
  context.direction = rtl ? 'rtl' : 'ltr';
  context.textAlign = rtl ? 'right' : 'left';
  for (const { text, x, y, size } of lines) {
    context.font = `${size}px ${FONT_FOR[script]}`;
    context.fillText(text, x, y);
  }
  return format === 'jpeg' ? canvas.toBuffer('image/jpeg', 92) : canvas.toBuffer('image/png');
}

/** Points per scan pixel on a letter page. */
const SCALE = 612 / SCAN.width;

/**
 * A one-page PDF of the scan. With `textLayer`, it also has invisible text
 * over the picture, as OCR tools and many scanners add ("searchable PDF").
 */
export async function makeScannedPdf({ format = 'png', textLayer = false, lines = SCAN_LINES, script = 'latin' } = {}) {
  const doc = await PDFDocument.create();
  const bytes = makeScanImage({ format, lines, script });
  const image = format === 'jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
  const page = doc.addPage([612, 792]);
  page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });

  if (textLayer) {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.node.setFontDictionary(PDFName.of('OCR'), font.ref);
    const ops = lines.map(({ text, x, y, size }) =>
      `BT /OCR ${size * SCALE} Tf 3 Tr ${x * SCALE} ${792 - y * SCALE} Td ${font.encodeText(text).toString()} Tj ET`);
    const stream = doc.context.flateStream(ops.join('\n'));
    page.node.addContentStream(doc.context.register(stream));
  }
  return doc.save({ useObjectStreams: false });
}

/** Where a scan line ends up on the page: baseline start and size, in points. */
export function scanLineOnPage({ x, y, size }) {
  return { x: x * SCALE, y: 792 - y * SCALE, size: size * SCALE };
}
