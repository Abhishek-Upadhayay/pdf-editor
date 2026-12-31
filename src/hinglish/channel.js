import { SCHWA, isConsonant, isNasal, isVowel } from './devanagari.js';

/**
 * How people type each Hindi sound in Latin letters: for every phone (see
 * devanagari.js) in its context, the letters it may be typed as, with
 * their probabilities (learned from real typing; see
 * scripts/train-hinglish.mjs). P(typed | word) is the sum over all ways of
 * splitting the typed letters among the word's phones.
 */

/**
 * Unicode keeps letters with a nukta decomposed in NFC (क़ is क + ़), as
 * toPhones produces them.
 */
function normalizeKeys(table) {
  return Object.fromEntries(Object.entries(table).map(([key, value]) => [key.normalize('NFC'), value]));
}

/** Letters each phone may be typed as. "" means not typed at all. */
const CONSONANT_SPELLINGS = normalizeKeys({
  क: ['k', 'c', 'q', 'ck', 'kh'],
  'क़': ['q', 'k'],
  ख: ['kh', 'k'],
  'ख़': ['kh', 'k'],
  ग: ['g', 'gh'],
  'ग़': ['g', 'gh'],
  घ: ['gh', 'g'],
  ङ: ['n', 'ng'],
  च: ['ch', 'c'],
  छ: ['chh', 'ch', 'c', 'cch', 'chch'],
  ज: ['j', 'z', 'jh'],
  'ज़': ['z', 'j'],
  झ: ['jh', 'j', 'z'],
  ञ: ['n', 'ny'],
  ट: ['t', 'tt', 'th'],
  ठ: ['th', 't'],
  ड: ['d', 'dd', 'dh'],
  'ड़': ['d', 'r', 'rh', 'dh', 'rd'],
  ढ: ['dh', 'd'],
  'ढ़': ['dh', 'rh', 'd', 'r'],
  ण: ['n', 'nh'],
  त: ['t', 'th', 'tt'],
  थ: ['th', 't'],
  द: ['d', 'dh'],
  ध: ['dh', 'd'],
  न: ['n', 'nn'],
  ऩ: ['n'],
  प: ['p'],
  फ: ['ph', 'f', 'p'],
  'फ़': ['f', 'ph'],
  ब: ['b', 'bh', 'v'],
  भ: ['bh', 'b'],
  म: ['m', 'mm'],
  य: ['y', 'i', 'e', ''],
  'य़': ['y'],
  र: ['r', 'rr'],
  ऱ: ['r'],
  ल: ['l', 'll'],
  ळ: ['l'],
  ऴ: ['l'],
  व: ['v', 'w', 'u', 'o', 'b'],
  श: ['sh', 's'],
  ष: ['sh', 's'],
  स: ['s', 'c', 'sh', 'ss'],
  ह: ['h'],
  क्ष: ['ksh', 'x', 'ks', 'sh', 'chh', 'kch'],
  क्स: ['ks', 'x', 'cs', 'kas', 'ex'],
  ज्ञ: ['gy', 'jn', 'gn', 'gya'],
});

const VOWEL_SPELLINGS = {
  अ: ['a', 'aa', 'e', 'u'],
  आ: ['a', 'aa', 'ah', 'aah'],
  इ: ['i', 'e', 'ee', 'y'],
  ई: ['i', 'ee', 'ii', 'ea', 'ie', 'y', 'e'],
  उ: ['u', 'o', 'oo'],
  ऊ: ['u', 'oo', 'uu', 'ou', 'o'],
  ऋ: ['ri', 'ru', 'r', 'ra', 're'],
  ॠ: ['ri', 'ru'],
  ऌ: ['li', 'lri'],
  ए: ['e', 'ei', 'ae', 'ay', 'ai', 'ey', 'a', 'ee', 'i'],
  ऐ: ['ai', 'e', 'ae', 'ei', 'ay', 'ey', 'a', 'i'],
  ओ: ['o', 'oh', 'oo', 'au', 'ou'],
  औ: ['au', 'ou', 'o', 'ow', 'aw', 'ao'],
  ऑ: ['o', 'aw', 'au', 'a'],
  ऍ: ['e', 'a', 'ai'],
  ऎ: ['e'],
  ऒ: ['o'],
};

const SCHWA_SPELLINGS = ['a', '', 'u', 'e', 'o', 'i'];
const NASAL_SPELLINGS = ['n', 'm', '', 'ng'];
const VISARGA_SPELLINGS = ['h', '', 'ha'];

const BASE = (phone) => phone.replace('\u093C', '');
const ASPIRATE = { क: 'ख', ग: 'घ', च: 'छ', ज: 'झ', ट: 'ठ', ड: 'ढ', त: 'थ', द: 'ध', प: 'फ', ब: 'भ' };
const LABIALS = new Set(['प', 'फ', 'ब', 'भ', 'म']);

/** True if consonant `a` doubles `b`, as in अच्छा, पत्ता, बुद्ध: people type them once. */
function doubles(a, b) {
  if (!b || !isConsonant(b) || a.length > 2 || b.length > 2) return false;
  const [x, y] = [BASE(a), BASE(b)];
  return x === y || ASPIRATE[x] === y;
}

/**
 * Which schwas Hindi doesn't pronounce between syllables: one in the
 * context V C [ə] C V (a consonant with a vowel on each side), deciding
 * right to left, so that a schwa dropped later in the word counts as
 * gone (Ohala's rule: समझना is "samajhna", not "samjhna").
 */
function droppedSchwas(phones) {
  const dropped = new Array(phones.length).fill(false);
  // The last one goes too, in words of more than one syllable.
  const last = phones.findLastIndex((p) => !isNasal(p) && p !== 'ः');
  const syllables = phones.filter((p) => p === SCHWA || isVowel(p)).length;
  if (phones[last] === SCHWA && syllables > 1) dropped[last] = true;
  const sounded = (i) => phones[i] !== undefined && (isVowel(phones[i]) || (phones[i] === SCHWA && !dropped[i]));
  for (let i = phones.length - 1; i >= 0; i--) {
    if (phones[i] !== SCHWA) continue;
    if (sounded(i - 2) && isConsonant(phones[i - 1] ?? '') && isConsonant(phones[i + 1] ?? '') && sounded(i + 2)) dropped[i] = true;
  }
  return dropped;
}

/**
 * The context each phone of a word is typed in, as keys into the model:
 * consonants doubling the next one ("|g"); word-final vowels ("|f");
 * schwas at the end ("|f"), where Hindi drops them between syllables
 * ("|d"), or elsewhere; nasals before p/b/m ("|b") or at the end ("|f").
 * ँ is typed like ं.
 * @param {string[]} phones
 * @returns {string[]}
 */
export function keysOf(phones) {
  const dropped = droppedSchwas(phones);
  return phones.map((phone, i) => {
    const next = phones[i + 1];
    const atEnd = phones.slice(i + 1).every((p) => isNasal(p) || p === 'ः');
    if (phone === SCHWA) return atEnd ? `${SCHWA}|f` : dropped[i] ? `${SCHWA}|d` : SCHWA;
    if (isNasal(phone)) {
      if (next && LABIALS.has(BASE(next))) return 'ं|b';
      return next === undefined ? 'ं|f' : 'ं';
    }
    if (phone === 'ः') return 'ः';
    if (isVowel(phone)) {
      // Right after another vowel, people often type a glide: आए "aaye".
      const previous = phones[i - 1];
      if (previous !== undefined && (previous === SCHWA || isVowel(previous))) return `${phone}|h`;
      return atEnd ? `${phone}|f` : phone;
    }
    if (doubles(phone, next)) return `${phone}|g`;
    // In a cluster, a vowel is sometimes typed between: ब्रह्म "braham".
    return next !== undefined && isConsonant(next) ? `${phone}|c` : phone;
  });
}

/** The spellings a phone may have in its context. */
export function spellingsOf(key) {
  const [phone, context] = key.split('|');
  // A letter typed after a word's last consonant is a vowel, not its schwa.
  if (phone === SCHWA) return context === 'f' ? ['', 'a'] : SCHWA_SPELLINGS;
  if (phone === 'ं' || phone === 'ँ') return NASAL_SPELLINGS;
  if (phone === 'ः') return VISARGA_SPELLINGS;
  if (VOWEL_SPELLINGS[phone]) {
    const own = VOWEL_SPELLINGS[phone];
    return context === 'h' ? [...new Set([...own, ...own.map((s) => `y${s}`), ...own.map((s) => `w${s}`)])] : own;
  }
  const listed = CONSONANT_SPELLINGS[phone] ?? CONSONANT_SPELLINGS[BASE(phone)] ?? [];
  // Any one-letter spelling may be doubled, as in "rubber" for रबर.
  const own = [...new Set([...listed, ...listed.filter((s) => s.length === 1).map((s) => s + s)])];
  // A doubled consonant: typed in full, by its first letter, or not at all.
  if (context === 'g') return [...new Set([...own, ...own.map((s) => s[0]), ''])];
  if (context === 'c') return [...new Set([...own, ...own.map((s) => `${s}a`), ...own.map((s) => `${s}e`)])];
  return own;
}

/** Every context key the model has, with its spellings (for training). */
export function allContexts() {
  const keys = [];
  for (const phone of Object.keys(CONSONANT_SPELLINGS)) keys.push(phone, `${phone}|g`, `${phone}|c`);
  for (const phone of Object.keys(VOWEL_SPELLINGS)) keys.push(phone, `${phone}|f`, `${phone}|h`);
  keys.push(SCHWA, `${SCHWA}|f`, `${SCHWA}|d`, 'ं', 'ं|b', 'ं|f', 'ः');
  return keys;
}


/**
 * P(typed | phones): the probability that someone typing this word in Latin
 * letters types exactly `typed`, summed over the ways to split it.
 * @param {Record<string, Record<string, number>>} model - key → spelling → probability
 * @param {string[]} phones
 * @param {string} typed - lowercase letters
 * @param {(key: string, spelling: string, weight: number) => void} [collect] - for training: called
 *   with each spelling's share of the probability (posterior), when given
 */
export function typingProbability(model, phones, typed, collect) {
  const n = phones.length;
  const m = typed.length;
  const keys = keysOf(phones);
  // forward[i][j]: phones 0..i-1 typed as typed[0..j-1]
  const forward = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  forward[0][0] = 1;
  for (let i = 0; i < n; i++) {
    const table = model[keys[i]];
    if (!table) return 0;
    for (let j = 0; j <= m; j++) {
      const here = forward[i][j];
      if (here === 0) continue;
      for (const spelling in table) {
        if (j + spelling.length > m || !typed.startsWith(spelling, j)) continue;
        forward[i + 1][j + spelling.length] += here * table[spelling];
      }
    }
  }
  const total = forward[n][m];
  if (!collect || total === 0) return total;
  const backward = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  backward[n][m] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const table = model[keys[i]];
    for (let j = m; j >= 0; j--) {
      let sum = 0;
      for (const spelling in table) {
        if (j + spelling.length > m || !typed.startsWith(spelling, j)) continue;
        const after = backward[i + 1][j + spelling.length];
        if (after === 0) continue;
        const p = table[spelling] * after;
        sum += p;
        if (forward[i][j] > 0) collect(keys[i], spelling, (forward[i][j] * p) / total);
      }
      backward[i][j] = sum;
    }
  }
  return total;
}
