// Builds the Hindi word list for Hinglish typing (src/hinglish/), from two
// frequency lists: wordfreq's (Wikipedia, web text, Twitter and Reddit;
// msgpack) and one from film subtitles (OpenSubtitles 2018), which has
// more of everyday speech. Both are CC BY-SA 4.0.
import { gunzipSync } from 'node:zlib';
import { toPhones } from '../src/hinglish/devanagari.js';

/** Decodes the msgpack subset wordfreq's files use. */
function decodeMsgpack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  let p = 0;
  const string = (n) => {
    const s = text.decode(bytes.subarray(p, p + n));
    p += n;
    return s;
  };
  const array = (n) => Array.from({ length: n }, () => read());
  const map = (n) => Object.fromEntries(Array.from({ length: n }, () => [read(), read()]));
  function read() {
    const b = bytes[p++];
    if (b <= 0x7f) return b;
    if (b <= 0x8f) return map(b & 0x0f);
    if (b <= 0x9f) return array(b & 0x0f);
    if (b <= 0xbf) return string(b & 0x1f);
    if (b >= 0xe0) return b - 256;
    const u8 = () => bytes[p++];
    const u16 = () => ((p += 2), view.getUint16(p - 2));
    const u32 = () => ((p += 4), view.getUint32(p - 4));
    switch (b) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xcc: return u8();
      case 0xcd: return u16();
      case 0xce: return u32();
      case 0xd0: return ((p += 1), view.getInt8(p - 1));
      case 0xd1: return ((p += 2), view.getInt16(p - 2));
      case 0xd2: return ((p += 4), view.getInt32(p - 4));
      case 0xd9: return string(u8());
      case 0xda: return string(u16());
      case 0xdb: return string(u32());
      case 0xdc: return array(u16());
      case 0xdd: return array(u32());
      case 0xde: return map(u16());
      case 0xdf: return map(u32());
      default: throw new Error(`Unexpected msgpack type 0x${b.toString(16)}`);
    }
  }
  return read();
}

/**
 * wordfreq's "cBpack": a header, then lists of words by frequency, the
 * n-th list holding words that make up 10^(-n/100) of all words.
 * @returns {Map<string, number>} word -> share of all words
 */
export function readWordfreq(gzipped) {
  const [header, ...bins] = decodeMsgpack(gunzipSync(gzipped));
  if (header?.format !== 'cB') throw new Error('Not a wordfreq cBpack file');
  const words = new Map();
  bins.forEach((bin, n) => {
    for (const word of bin) words.set(word.normalize('NFC'), 10 ** (-n / 100));
  });
  return words;
}

/** "word count" lines. @returns {Map<string, number>} word -> share */
export function readCounts(text) {
  const counts = new Map();
  let total = 0;
  for (const line of text.split('\n')) {
    const [word, count] = line.trim().split(' ');
    if (!word || !Number(count)) continue;
    counts.set(word.normalize('NFC'), Number(count));
    total += Number(count);
  }
  for (const [word, count] of counts) counts.set(word, count / total);
  return counts;
}

/**
 * The word list: Hindi words with their frequency per billion words,
 * most frequent first, as "word<TAB>frequency" lines.
 */
export function buildHindiWords(wordfreq, subtitles) {
  const words = new Map();
  for (const word of new Set([...wordfreq.keys(), ...subtitles.keys()])) {
    if (!/^[\u0900-\u097F]+$/.test(word) || !toPhones(word)) continue;
    words.set(word, 0.75 * (wordfreq.get(word) ?? 0) + 0.25 * (subtitles.get(word) ?? 0));
  }
  // Informal text often leaves out the nasal sign: नही for नहीं, दोनो for
  // दोनों. Where the word with it is far more common, the other is taken as
  // its misspelling and counted as the proper word.
  for (const [word, share] of [...words]) {
    if (!/[\u093E-\u094C\u0905-\u0914]$/.test(word)) continue;
    const proper = `${word}\u0902`;
    const properShare = words.get(proper);
    if (properShare && properShare >= 3 * share) {
      words.set(proper, properShare + share);
      words.delete(word);
    }
  }
  return [...words]
    .sort((a, b) => b[1] - a[1])
    .map(([word, share]) => `${word}\t${Number((share * 1e9).toPrecision(3))}`)
    .join('\n');
}

export const HINDI_WORDS_LICENSE = `The Hindi word list (hi-words.tsv) is derived from:

- wordfreq 3.2 by Robyn Speer, small_hi list (https://github.com/rspeer/wordfreq),
  licensed under CC BY-SA 4.0. It contains data from Wikipedia, OSCAR
  web text, Twitter and Reddit.
- FrequencyWords by Hermit Dave, hi_full list from OpenSubtitles 2018
  (https://github.com/hermitdave/FrequencyWords), licensed under CC BY-SA 4.0.
  Data from OpenSubtitles (http://www.opensubtitles.org/) via OPUS
  (http://opus.nlpl.eu/OpenSubtitles.php).

The word list is licensed under the Creative Commons Attribution-ShareAlike
4.0 International License: https://creativecommons.org/licenses/by-sa/4.0/
`;
