import attestedText from './attested.tsv?raw';
import officeWords from './office-words.txt?raw';
import typingModel from './typing-model.json';
import { parseDictionary } from './dictionary.js';
import { createTransliterator, parseAttested } from './transliterate.js';

/**
 * Hinglish typing: Hindi words typed in Latin letters, turned into
 * Devanagari. Everything runs on this device. The word list (about 1 MB)
 * is served by the app (see scripts/prepare-assets.mjs) and downloaded the
 * first time it's needed.
 */

// Office words the general list lacks, as about 2 per million words.
const OFFICE_FREQUENCY = 2000;

let loading = null;

/** The transliterator, once its word list has loaded. */
export function loadTransliterator() {
  loading ??= (async () => {
    let words = '';
    try {
      const response = await fetch(new URL(`${import.meta.env.BASE_URL}hinglish/hi-words.tsv`, window.location.href));
      if (response.ok) words = await response.text();
    } catch {
      // Without the word list, words are spelled out sound by sound.
    }
    const office = officeWords.split('\n').filter((line) => line && !line.startsWith('#')).map((word) => `${word}\t${OFFICE_FREQUENCY}`);
    const dictionary = parseDictionary(`${words}\n${office.join('\n')}`);
    return createTransliterator({ dictionary, model: typingModel.model, attested: parseAttested(attestedText) });
  })();
  loading.catch(() => {
    loading = null;
  });
  return loading;
}
