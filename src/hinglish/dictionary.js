import { SCHWA, isConsonant, isNasal, isVowel, toPhones } from './devanagari.js';

/**
 * Hindi words, found by how they could be typed. Each word is filed under
 * the consonants people type for it ("skeletons"): नमस्ते under "NMST",
 * whether someone types "namaste" or "namastey". Vowels, h and the glides
 * y, v and w are left out of skeletons, because people type those in so
 * many ways; the typing model sorts out the candidates.
 */

const CLASS_OF = {
  क: 'K', ख: 'K', ग: 'G', घ: 'G', ङ: 'N', च: 'C', छ: 'C', ज: 'J', झ: 'J', ञ: 'N',
  ट: 'T', ठ: 'T', ड: 'D', ढ: 'D', ण: 'N', त: 'T', थ: 'T', द: 'D', ध: 'D', न: 'N', ऩ: 'N',
  प: 'P', फ: 'P', ब: 'B', भ: 'B', म: 'M', य: '', र: 'R', ऱ: 'R', ल: 'L', ळ: 'L', ऴ: 'L',
  व: '', श: 'S', ष: 'S', स: 'S', ह: '',
};
const NUKTA_CLASS = { क: 'K', ख: 'K', ग: 'G', ज: 'J', ड: 'D', ढ: 'D', फ: 'P', य: '' };
const LABIAL = new Set(['P', 'B', 'M']);
const MAX_SKELETONS = 8;

/** Letters typed for each skeleton class; anything else is left out. */
const TYPED_CLASS = {
  k: 'K', q: 'K', c: 'C', g: 'G', j: 'J', z: 'J', t: 'T', d: 'D', n: 'N', p: 'P', f: 'P',
  b: 'B', m: 'M', r: 'R', l: 'L', s: 'S', x: 'KS',
};

const collapse = (skeleton) => skeleton.replace(/(.)\1+/g, '$1');

/**
 * The classes a typed letter may stand for, at position i. Most letters
 * have one. English spellings of borrowed words add a few: a soft c or g
 * ("police", "college"), "tch" ("match"), "sch" ("school"), "tion".
 */
function typedClasses(letters, i) {
  const ch = letters[i];
  const next = letters[i + 1];
  const soft = next === 'e' || next === 'i' || next === 'y';
  if (ch === 'c') {
    // "ch" (and the first c of "cch") is च or छ.
    if (next === 'h' || letters.startsWith('ch', i + 1)) return letters[i - 1] === 's' ? ['C', 'K'] : ['C'];
    return soft ? ['S', 'K'] : ['K'];
  }
  if (ch === 'g' && soft) return ['G', 'J'];
  if (ch === 't' && letters.startsWith('ch', i + 1)) return ['', 'T'];
  if (ch === 't' && letters.startsWith('ion', i + 1)) return ['S', 'T'];
  return [TYPED_CLASS[ch] ?? ''];
}

/** The skeletons of something typed in Latin letters. */
export function typedSkeletons(typed) {
  const letters = typed.toLowerCase();
  let partial = [''];
  for (let i = 0; i < letters.length; i++) {
    const classes = typedClasses(letters, i);
    if (classes.length === 1) {
      partial = partial.map((s) => s + classes[0]);
      continue;
    }
    const next = [];
    for (const start of partial) for (const c of classes) next.push(start + c);
    partial = next.slice(0, MAX_SKELETONS);
  }
  return [...new Set(partial.map(collapse))];
}

/** The usual skeleton of something typed. */
export const typedSkeleton = (typed) => typedSkeletons(typed)[0];

/** The classes a phone may add to a skeleton (several where people differ). */
function phoneClasses(phone, next) {
  if (phone === SCHWA || isVowel(phone)) return phone === 'ऋ' || phone === 'ॠ' ? ['R'] : [''];
  if (isNasal(phone)) {
    // Typed "n", "m" before p, b, m and at the end ("evam"), or not at all.
    const before = next && isConsonant(next) ? phoneClasses(next)[0] : '';
    return LABIAL.has(before) || next === undefined ? ['M', 'N', ''] : ['N', ''];
  }
  if (phone === 'ः') return [''];
  if (phone === 'क्ष') return ['KS', 'C', 'S'];
  if (phone === 'क्स') return ['KS'];
  if (phone === 'ज्ञ') return ['G', 'JN'];
  const base = phone[0];
  if (phone.length > 1) {
    // With a nukta: ड़ is typed "d" or "r".
    if (base === 'ड' || base === 'ढ') return ['D', 'R'];
    return [NUKTA_CLASS[base] ?? CLASS_OF[base] ?? ''];
  }
  return [CLASS_OF[base] ?? ''];
}

/** The skeletons a word may be typed with (at most a few). */
export function wordSkeletons(phones) {
  let partial = [''];
  phones.forEach((phone, i) => {
    const classes = phoneClasses(phone, phones[i + 1]);
    const next = [];
    for (const start of partial) for (const c of classes) next.push(start + c);
    partial = [...new Set(next)].slice(0, MAX_SKELETONS);
  });
  return [...new Set(partial.map(collapse))];
}

/**
 * Parses a word list ("word<TAB>frequency" per line, most frequent first;
 * frequency per billion words) into a searchable dictionary. Lines without
 * a tab (comments) are skipped, and so is a word seen before.
 * @param {string} text
 */
export function parseDictionary(text) {
  const words = [];
  const index = new Map();
  const seen = new Set();
  for (const line of text.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const word = line.slice(0, tab).normalize('NFC');
    if (seen.has(word)) continue;
    const phones = toPhones(word);
    if (!phones) continue;
    seen.add(word);
    const id = words.length;
    words.push({ word, phones, logFrequency: Math.log(Number(line.slice(tab + 1)) / 1e9) });
    for (const skeleton of wordSkeletons(phones)) {
      if (!index.has(skeleton)) index.set(skeleton, []);
      index.get(skeleton).push(id);
    }
  }
  return {
    size: words.length,
    /** The words that could have been typed as `typed`. */
    candidates(typed) {
      const ids = new Set();
      for (const skeleton of typedSkeletons(typed)) for (const id of index.get(skeleton) ?? []) ids.add(id);
      return [...ids].map((id) => words[id]);
    },
    /** Every word, most frequent first. */
    entries() {
      return words;
    },
    /** True if the Devanagari word is in the dictionary. */
    has(word) {
      return seen.has(word);
    },
  };
}
