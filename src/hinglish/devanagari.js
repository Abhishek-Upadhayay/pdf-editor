/**
 * Hindi words as sequences of sounds ("phones"), and back.
 *
 * A word is split into consonants, vowels, the short "a" every consonant
 * carries unless a vowel sign or a virama follows (the schwa, "ə"), and
 * nasalization. Typing Hindi in Latin letters (Hinglish) maps each phone
 * to a few letters, or to none: most people don't type a final schwa
 * ("kamal" for कमल) or one Hindi doesn't pronounce ("samajhna" for समझना).
 */

const VIRAMA = '\u094D';
const NUKTA = '\u093C';

/** Consonant letters (without nukta). */
const CONSONANT = /[\u0915-\u0939\u0958-\u095F]/;
/** Vowel signs and the independent vowels they stand for. */
const SIGN_TO_VOWEL = {
  'ा': 'आ', 'ि': 'इ', 'ी': 'ई', 'ु': 'उ', 'ू': 'ऊ', 'ृ': 'ऋ', 'ॄ': 'ॠ', 'ॢ': 'ऌ',
  'ॅ': 'ऍ', 'ॆ': 'ऎ', 'े': 'ए', 'ै': 'ऐ', 'ॉ': 'ऑ', 'ॊ': 'ऒ', 'ो': 'ओ', 'ौ': 'औ',
};
const VOWEL_TO_SIGN = Object.fromEntries(Object.entries(SIGN_TO_VOWEL).map(([sign, vowel]) => [vowel, sign]));
const INDEPENDENT = /[\u0904-\u0914\u0960\u0961\u0972-\u0977]/;
const NASALS = new Set(['\u0901', '\u0902']); // chandrabindu, anusvara
const VISARGA = '\u0903';

/** Conjuncts people type as one sound: क्ष "ksh", ज्ञ "gy", क्स "x". */
const CLUSTERS = ['क्ष', 'ज्ञ', 'क्स'];

export const SCHWA = 'ə';
export const isConsonant = (phone) => phone !== SCHWA && (CONSONANT.test(phone[0]) && phone !== 'ः');
export const isVowel = (phone) => INDEPENDENT.test(phone) || phone === 'अ';
export const isNasal = (phone) => NASALS.has(phone);

/** True if the text has Devanagari letters. */
export const hasDevanagari = (text) => /[\u0900-\u097F]/.test(text);

/**
 * A Devanagari word as phones: consonants (with their nukta), vowels as
 * independent letters (ि and इ are both "इ"), "ə" for the inherent vowel,
 * nasal signs and visarga. Returns null for text that isn't a plain
 * Devanagari word.
 * @param {string} word
 * @returns {string[] | null}
 */
export function toPhones(word) {
  const chars = [...word.normalize('NFC')];
  const phones = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (CONSONANT.test(ch)) {
      let phone = ch;
      if (chars[i + 1] === NUKTA) {
        phone += NUKTA;
        i += 1;
      }
      const cluster = CLUSTERS.find((c) => c === phone + (chars[i + 1] ?? '') + (chars[i + 2] ?? ''));
      if (cluster) {
        phone = cluster;
        i += 2;
      }
      phones.push(phone);
      const next = chars[i + 1];
      if (next === VIRAMA) i += 1;
      else if (!SIGN_TO_VOWEL[next]) phones.push(SCHWA);
    } else if (SIGN_TO_VOWEL[ch]) {
      phones.push(SIGN_TO_VOWEL[ch]);
    } else if (INDEPENDENT.test(ch)) {
      phones.push(ch);
    } else if (NASALS.has(ch) || ch === VISARGA) {
      phones.push(ch);
    } else if (ch === '\u200C' || ch === '\u200D' || ch === NUKTA) {
      // Joiners don't change the sounds; a stray nukta is dropped.
    } else {
      return null;
    }
  }
  return phones.length ? phones : null;
}

/**
 * Phones back to a Devanagari word: a consonant followed by another takes
 * a virama, a vowel after a consonant becomes its sign.
 * @param {string[]} phones
 */
export function fromPhones(phones) {
  let out = '';
  phones.forEach((phone, i) => {
    const previous = phones[i - 1];
    const next = phones[i + 1];
    if (phone === SCHWA) return;
    if (isVowel(phone)) {
      out += previous && isConsonant(previous) && VOWEL_TO_SIGN[phone] ? VOWEL_TO_SIGN[phone] : phone;
    } else if (isConsonant(phone)) {
      out += phone;
      // Another consonant, or nothing at all, right after: no vowel between.
      if (next === undefined || isConsonant(next) || isNasal(next)) out += VIRAMA;
    } else {
      out += phone;
    }
  });
  return out.normalize('NFC');
}
