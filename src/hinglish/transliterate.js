import { typingProbability } from './channel.js';
import { SCHWA, fromPhones, isConsonant, isNasal, isVowel, toPhones } from './devanagari.js';
import { trainPhoneModel } from './phone-lm.js';

/**
 * Hinglish to Hindi: the Devanagari words someone typing `typed` most
 * likely meant. A word is scored by how common it is and by how likely
 * this typing of it is (the typing model, channel.js): the classic
 * noisy-channel approach, P(word) × P(typed | word).
 *
 * Candidates come from the dictionary, found by their consonants
 * (dictionary.js), and from spelling the typed letters out sound by sound
 * (for names and other words the dictionary doesn't have), ranked with a
 * model of which sound sequences make Hindi words (phone-lm.js).
 */

// Tuned on the development half of the Dakshina sentences (see
// scripts/train-hinglish.mjs).
/** How much word frequency counts against the typing model. */
const FREQUENCY_WEIGHT = 1.3;
/** log P(a word is one the dictionary doesn't have). */
const LOG_UNKNOWN = Math.log(0.05);
/** Spellings kept per typed letter while spelling a word out. */
const BEAM = 24;
const GENERATED = 12;
/**
 * Alternatives far less likely than the best aren't worth showing: within
 * this many log units are 96% of the right words that don't come first.
 */
const PLAUSIBLE = 10;

/**
 * For spelling out typed letters: every way a run of letters can be typed
 * for a phone, by its first letter, with the best log probability any
 * context gives it. The final ranking uses the exact model.
 */
function spellingIndex(model) {
  const best = new Map();
  for (const [key, table] of Object.entries(model)) {
    const phone = key.split('|')[0];
    for (const [spelling, p] of Object.entries(table)) {
      if (!spelling) continue;
      const id = `${phone}\u0000${spelling}`;
      if (!best.has(id) || best.get(id).logp < Math.log(p)) best.set(id, { phone, spelling, logp: Math.log(p) });
    }
  }
  const byLetter = new Map();
  for (const option of best.values()) {
    const letter = option.spelling[0];
    if (!byLetter.has(letter)) byLetter.set(letter, []);
    byLetter.get(letter).push(option);
  }
  return byLetter;
}

/** The best log probability of a silent schwa, in any context. */
const silentSchwa = (model) =>
  Math.log(Math.max(...Object.entries(model).filter(([k]) => k.startsWith(SCHWA)).map(([, t]) => t[''] ?? 0)));

/**
 * Spellings people actually typed that the model would underrate, as
 * "typed<TAB>word<TAB>share" lines: the share of the word's typings that
 * were this one. English spellings of borrowed words, mostly ("delhi").
 */
export function parseAttested(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    const [typed, word, share] = line.split('\t');
    if (!share) continue;
    if (!map.has(typed)) map.set(typed, []);
    map.get(typed).push({ word: word.normalize('NFC'), share: Number(share) });
  }
  return map;
}

/**
 * @param {object} options
 * @param {ReturnType<import('./dictionary.js').parseDictionary>} options.dictionary
 * @param {object} options.model - the typing model
 * @param {ReturnType<typeof parseAttested>} [options.attested]
 */
export function createTransliterator({ dictionary, model, attested = new Map() }) {
  let phoneModel = null;
  let spellings = null;
  let silent = 0;
  const known = new Map();
  for (const entry of dictionary.entries()) if (!known.has(entry.word)) known.set(entry.word, entry);

  function prepare() {
    if (phoneModel) return;
    // Common words count more, but not by their full frequency, or a few
    // function words would decide every spelling. Attested words count too,
    // which matters when the word list couldn't be loaded.
    const words = [...dictionary.entries()].map((entry) => ({ phones: entry.phones, weight: 1 + Math.max(0, entry.logFrequency + 16) }));
    for (const list of attested.values()) {
      for (const { word } of list) {
        const phones = known.has(word) ? null : toPhones(word);
        if (phones) words.push({ phones, weight: 1 });
      }
    }
    phoneModel = trainPhoneModel(words);
    spellings = spellingIndex(model);
    silent = silentSchwa(model);
  }

  /** Words spelled out from the typed letters, sound by sound. */
  function spellOut(typed) {
    prepare();
    const m = typed.length;
    const beams = Array.from({ length: m + 1 }, () => []);
    beams[0].push({ phones: [], score: 0 });
    for (let j = 0; j <= m; j++) {
      let here = beams[j];
      // A consonant may be followed by a schwa nobody types ("kamal").
      for (const h of [...here]) {
        const last = h.phones.at(-1);
        if (last && isConsonant(last)) {
          here.push({ phones: [...h.phones, SCHWA], score: h.score + silent + phoneModel.logNext(['^', ...h.phones], SCHWA) });
        }
      }
      // Keep the best few of those with the same letters typed.
      const unique = new Map();
      for (const h of here) {
        const id = h.phones.join(' ');
        if (!unique.has(id) || unique.get(id).score < h.score) unique.set(id, h);
      }
      here = [...unique.values()].sort((a, b) => b.score - a.score).slice(0, BEAM);
      beams[j] = here;
      if (j === m) break;
      for (const h of here) {
        const last = h.phones.at(-1);
        for (const { phone, spelling, logp } of spellings.get(typed[j]) ?? []) {
          if (j + spelling.length > m || !typed.startsWith(spelling, j)) continue;
          if (phone === SCHWA && !(last && isConsonant(last))) continue;
          if (isNasal(phone) && !(last && (last === SCHWA || isVowel(last)))) continue;
          if (phone === 'ः' && !(last && (last === SCHWA || isVowel(last)))) continue;
          const score = h.score + logp + phoneModel.logNext(['^', ...h.phones], phone);
          beams[j + spelling.length].push({ phones: [...h.phones, phone], score });
        }
      }
    }
    return beams[m].map((h) => h.phones);
  }

  /**
   * The best Devanagari words for a typed Latin word, best first.
   * @param {string} typed - Latin letters
   * @param {number} [count]
   * @returns {Array<{ text: string, score: number, known: boolean }>}
   */
  function suggest(typed, count = 5) {
    const letters = typed.toLowerCase();
    const byText = new Map();
    const seen = new Map((attested.get(letters) ?? []).map(({ word, share }) => [word, share]));
    const consider = (text, phones, entry) => {
      if (byText.has(text)) return;
      // Someone typed it this way: at least that often.
      const p = Math.max(typingProbability(model, phones, letters), seen.get(text) ?? 0);
      if (p === 0) return;
      const prior = entry ? entry.logFrequency : LOG_UNKNOWN + phoneModel.logWord(phones);
      byText.set(text, { text, score: Math.log(p) + FREQUENCY_WEIGHT * prior, known: Boolean(entry) });
    };
    for (const [word] of seen) {
      const entry = known.get(word);
      const phones = entry?.phones ?? toPhones(word);
      if (phones) consider(word, phones, entry);
    }
    for (const entry of dictionary.candidates(letters)) consider(entry.word, entry.phones, entry);
    for (const phones of spellOut(letters).slice(0, GENERATED * 2)) {
      const text = fromPhones(phones);
      const entry = known.get(text);
      consider(text, entry?.phones ?? phones, entry);
    }
    const ranked = [...byText.values()].sort((a, b) => b.score - a.score);
    return ranked.filter((s) => ranked[0].score - s.score <= PLAUSIBLE).slice(0, count);
  }

  return { suggest };
}
