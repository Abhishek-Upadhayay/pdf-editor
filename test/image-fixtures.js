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
for (const [file, family] of [['NotoSansDevanagari-Regular.ttf', 'Fixture Devanagari'], ['NotoSansDevanagari-Bold.ttf', 'Fixture Devanagari Bold'], ['NotoSansArabic-Regular.ttf', 'Fixture Arabic']]) {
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

// ---------- Office scans ----------
// What government and office documents often look like: a dense, fully
// justified Hindi letter, scanned with a phone at 150 dpi (soft focus,
// grain, a slight tilt, JPEG), and a landscape table scanned on an upright
// page, so its text runs sideways.

const A4_150 = { width: 1241, height: 1754, dpi: 150 };

/** The letter's lines; `indent` in inches, `justify` to fill the column. */
export const OFFICE_LETTER_LINES = [
  { text: 'सेवा में,' },
  { text: 'विशेष सचिव, बेसिक शिक्षा अनुभाग–3,', indent: 0.75 },
  { text: 'उत्तर प्रदेश शासन, लखनऊ।', indent: 0.75 },
  { text: 'विषय–अशासकीय सहायता प्राप्त जूनियर हाई स्कूलों में रिक्त प्रधानाध्यापकों एवं सहायक अध्यापकों के चयन हेतु', bold: true, justify: true },
  { text: 'अधियाचन के सम्बन्ध में।', bold: true, indent: 0.55 },
  { text: 'महोदय,' },
  { text: 'कृपया उपर्युक्त विषयक निदेशालय के पत्रांक 1177/2026–27 दिनांक 03.11.2026 का संदर्भ ग्रहण', indent: 0.6, justify: true },
  { text: 'करने का कष्ट करें, जिसके द्वारा अशासकीय सहायता प्राप्त जूनियर हाई स्कूलों में रिक्त प्रधानाध्यापक एवं', justify: true },
  { text: 'सहायक अध्यापक के पदों को भरे जाने हेतु अधियाचन की सूचना ई–अधियाचन पोर्टल पर आनलाइन माध्यम से', justify: true },
  { text: 'अपलोड किये जाने हेतु अधियाचन का प्रारूप संलग्न कर ई–अधियाचन पोर्टल विकसित करने हेतु कार्मिक विभाग,', justify: true },
  { text: 'उत्तर प्रदेश शासन से अनुरोध किये जाने के सम्बन्ध में आवश्यक कार्यवाही किये जाने का अनुरोध किया गया है।' },
  { text: 'अवगत कराना है कि उक्त के सम्बन्ध में वरिष्ठ तकनीकि निदेशक, राष्ट्रीय सूचना केन्द्र, उत्तर प्रदेश,', indent: 0.6, justify: true },
  { text: 'लखनऊ द्वारा दिनांक 04.12.2026 को अधोहस्ताक्षरी से दूरभाष पर वार्ता कर दिनांक 07.12.2026 को संदर्भगत', justify: true },
  { text: 'प्रकरण में अग्रेत्तर कार्यवाही करने के सम्बन्ध में राष्ट्रीय सूचना केन्द्र, लखनऊ में अभिलेखों सहित वार्ता हेतु', justify: true },
  { text: 'बैठक आहूत की गयी। तत्क्रम में अधोहस्ताक्षरी द्वारा सम्बन्धित पटल सहायक व अभिलेखों सहित उक्त बैठक में', justify: true },
  { text: 'उपस्थित होकर वार्ता की गयी।' },
  { text: 'भवदीय', indent: 5.2 },
  { text: '(मनोज कुमार द्विवेदी)', bold: true, indent: 4.7 },
];

/** The table, before it's turned: column widths in inches, then the rows. */
export const SIDEWAYS_TABLE = {
  title: 'अनिवार्य योग्यता तथा शैक्षिक योग्यता अर्हताएं (सहायक अध्यापक)',
  columns: [0.7, 1.5, 1.4, 1.5, 4.6],
  rows: [
    ['क्र0सं0', 'पद का नाम', 'विषय का नाम', 'योग्यता का प्रकार', 'योग्यता'],
    ['1', 'सहायक अध्यापक', 'हिन्दी', 'अनिवार्य योग्यता', 'किसी मान्यता प्राप्त जू0हा0स्कूल के सहायक अध्यापक के पद'],
    ['2', 'सहायक अध्यापक', 'अंग्रेजी', 'अनिवार्य योग्यता', 'के लिए न्यूनतम अर्हताएं विश्वविद्यालय अनुदान आयोग द्वारा'],
    ['3', 'सहायक अध्यापक', 'संस्कृत', 'अनिवार्य योग्यता', 'मान्यता प्राप्त किसी विश्वविद्यालय से स्नातक उपाधि और राज्य'],
    ['4', 'सहायक अध्यापक', 'गणित/विज्ञान', 'अनिवार्य योग्यता', 'सरकार या राष्ट्रीय अध्यापक शिक्षा परिषद द्वारा मान्यता प्राप्त'],
    ['5', 'सहायक अध्यापक', 'सामाजिक विज्ञान', 'अनिवार्य योग्यता', 'कोई अध्यापक प्रशिक्षण पाठ्यक्रम होंगी, जो निम्नलिखित हैं'],
  ],
};

/** Deterministic noise, so fixtures are the same on every run. */
function noiseSource(seed) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  return () => Math.sqrt(-2 * Math.log(next() + 1e-9)) * Math.cos(2 * Math.PI * next());
}

const devanagari = (px, bold) => `${px}px "Fixture Devanagari${bold ? ' Bold' : ''}", "Fixture Sans"`;

/** Soft focus, a slight tilt, grain, shade along the top edge, and JPEG. */
function phoneScan(sharp, { width, height }, { tilt = 0.35, seed = 7 } = {}) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.filter = 'blur(0.6px)';
  context.translate(width / 2, height / 2);
  context.rotate((tilt * Math.PI) / 180);
  context.translate(-width / 2, -height / 2);
  context.drawImage(sharp, 0, 0, width, height);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.filter = 'none';
  const image = context.getImageData(0, 0, width, height);
  const grain = noiseSource(seed);
  for (let y = 0; y < height; y++) {
    const shade = 1 - 0.12 * Math.exp(-y / (height * 0.03));
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const n = grain() * 7;
      for (let c = 0; c < 3; c++) image.data[i + c] = Math.max(0, Math.min(255, image.data[i + c] * shade + n));
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toBuffer('image/jpeg', 72);
}

/**
 * The letter as a phone scan (JPEG bytes), and where each line is: the
 * pixel x where it starts and ends, its baseline y and font size in pixels
 * (before the tilt, which moves them by a pixel or two at most).
 */
export function makeOfficeLetterScan() {
  const { width, height, dpi } = A4_150;
  const ss = 2; // drawn at twice the size, then reduced, like an optical scan
  const sharp = createCanvas(width * ss, height * ss);
  const context = sharp.getContext('2d');
  context.fillStyle = '#fbfbf8';
  context.fillRect(0, 0, sharp.width, sharp.height);
  context.fillStyle = '#161616';
  const size = (11 / 72) * dpi;
  const left = 0.95 * dpi;
  const right = (8.27 - 0.6) * dpi;
  let y = 1.0 * dpi;
  const lines = [];
  for (const { text, indent = 0, bold = false, justify = false } of OFFICE_LETTER_LINES) {
    y += size * 1.3;
    context.font = devanagari(size * ss, bold);
    const x = left + indent * dpi;
    let end;
    if (justify) {
      const words = text.split(' ');
      const widths = words.map((word) => context.measureText(word).width / ss);
      const gap = (right - x - widths.reduce((a, b) => a + b, 0)) / (words.length - 1);
      let at = x;
      words.forEach((word, i) => {
        context.fillText(word, at * ss, y * ss);
        at += widths[i] + gap;
      });
      end = right;
    } else {
      context.fillText(text, x * ss, y * ss);
      end = x + context.measureText(text).width / ss;
    }
    lines.push({ text, x: Math.round(x), end: Math.round(end), y: Math.round(y), size });
  }
  return { jpeg: phoneScan(sharp, { width, height }), lines, ...A4_150 };
}

/**
 * The table drawn landscape, then turned a quarter clockwise onto an
 * upright page (its top is on the right), as a phone scan. Returns where
 * each cell's text and each rule is, in the landscape table's pixels, and
 * a function from those to the scan's pixels.
 */
export function makeSidewaysTableScan() {
  const { width, height, dpi } = A4_150;
  const ss = 2;
  const landWidth = height;
  const landHeight = width;
  const land = createCanvas(landWidth * ss, landHeight * ss);
  const context = land.getContext('2d');
  context.fillStyle = '#fbfbf8';
  context.fillRect(0, 0, land.width, land.height);
  context.fillStyle = '#161616';
  context.strokeStyle = '#222222';
  context.lineWidth = 2;
  const size = (12 / 72) * dpi;
  context.font = devanagari(size * 1.05 * ss, true);
  context.fillText(SIDEWAYS_TABLE.title, 3.2 * dpi * ss, 1.0 * dpi * ss);
  const top = 1.3 * dpi;
  const rowHeight = 0.42 * dpi;
  const xs = [0.9 * dpi];
  for (const inches of SIDEWAYS_TABLE.columns) xs.push(xs.at(-1) + inches * dpi);
  const cells = [];
  SIDEWAYS_TABLE.rows.forEach((row, r) => {
    context.font = devanagari(size * ss, r === 0);
    const baseline = top + r * rowHeight + rowHeight * 0.68;
    row.forEach((text, c) => {
      const x = xs[c] + 0.08 * dpi;
      context.fillText(text, x * ss, baseline * ss);
      cells.push({ text, row: r, column: c, x, end: x + context.measureText(text).width / ss, y: baseline, size });
    });
  });
  const rows = SIDEWAYS_TABLE.rows.length;
  const stroke = (x0, y0, x1, y1) => {
    context.beginPath();
    context.moveTo(x0 * ss, y0 * ss);
    context.lineTo(x1 * ss, y1 * ss);
    context.stroke();
  };
  for (let r = 0; r <= rows; r++) stroke(xs[0], top + r * rowHeight, xs.at(-1), top + r * rowHeight);
  for (const x of xs) stroke(x, top, x, top + rows * rowHeight);

  const sharp = createCanvas(width * ss, height * ss);
  const turned = sharp.getContext('2d');
  turned.translate(sharp.width, 0);
  turned.rotate(Math.PI / 2);
  turned.drawImage(land, 0, 0);
  /** Scan pixel of a landscape table pixel: the table's top is on the right. */
  const toScan = (x, y) => [width - y, x];
  return { jpeg: phoneScan(sharp, { width, height }, { seed: 11 }), cells, columnRules: xs, rowRules: Array.from({ length: rows + 1 }, (_, r) => top + r * rowHeight), toScan, ...A4_150 };
}

/** A PDF of A4 pages, one JPEG scan filling each. */
export async function makeScanPdf(...jpegs) {
  const doc = await PDFDocument.create();
  for (const jpeg of jpegs) {
    const image = await doc.embedJpg(jpeg);
    const page = doc.addPage([595.28, 841.89]);
    page.drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  return doc.save({ useObjectStreams: false });
}

// ---------- Scans in known styles ----------

const STYLE_FILES = { sans: 'Arimo', serif: 'Tinos', mono: 'Cousine' };
const styleName = ({ bold, italic }) => (bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular');
for (const base of Object.values(STYLE_FILES)) {
  for (const style of ['Regular', 'Bold', 'Italic', 'BoldItalic']) {
    const path = fileURLToPath(new URL(`../public/fonts/${base}-${style}.ttf`, import.meta.url));
    // @napi-rs/canvas doesn't pick faces by weight: one name per style.
    if (existsSync(path)) GlobalFonts.registerFromPath(path, `Fixture ${base} ${style}`);
  }
}

/**
 * A scan (PNG) of lines in given styles: { text, x, y (baseline), size,
 * family, bold, italic } in pixels of a 150 dpi letter page. Hindi in the
 * line is drawn in Noto Sans Devanagari, bold where the line is.
 */
export function makeStyledScan(lines) {
  const canvas = createCanvas(SCAN.width, SCAN.height);
  const context = canvas.getContext('2d');
  context.fillStyle = SCAN.paper;
  context.fillRect(0, 0, SCAN.width, SCAN.height);
  context.fillStyle = SCAN.ink;
  for (const { text, x, y, size, family = 'sans', bold = false, italic = false } of lines) {
    const latin = `"Fixture ${STYLE_FILES[family]} ${styleName({ bold, italic })}"`;
    context.font = `${size}px ${latin}, "Fixture Devanagari${bold ? ' Bold' : ''}"`;
    context.fillText(text, x, y);
  }
  // A little softness, as scanning gives.
  const soft = createCanvas(SCAN.width, SCAN.height);
  const softContext = soft.getContext('2d');
  softContext.filter = 'blur(0.6px)';
  softContext.drawImage(canvas, 0, 0);
  return soft.toBuffer('image/png');
}

/** A one-page PDF of a styled scan. */
export async function makeStyledScanPdf(lines) {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(makeStyledScan(lines));
  doc.addPage([612, 792]).drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  return doc.save({ useObjectStreams: false });
}
