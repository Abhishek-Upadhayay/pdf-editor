// Measures Hinglish typing on the test half of the Dakshina sentences
// (scripts/dakshina.mjs), which training never sees: for every word as
// someone typed it, is the Hindi word first among the suggestions, or
// among the first five? Needs the word list from scripts/prepare-assets.mjs.
//
//   node scripts/evaluate-hinglish.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDictionary } from '../src/hinglish/dictionary.js';
import { createTransliterator, parseAttested } from '../src/hinglish/transliterate.js';
import { runningText } from './dakshina.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...path) => readFileSync(join(root, ...path), 'utf8');
const office = read('src', 'hinglish', 'office-words.txt').split('\n').filter((l) => l && !l.startsWith('#')).map((w) => `${w}\t2000`);
const dictionary = parseDictionary(`${read('public', 'hinglish', 'hi-words.tsv')}\n${office.join('\n')}`);
const transliterator = createTransliterator({
  dictionary,
  model: JSON.parse(read('src', 'hinglish', 'typing-model.json')).model,
  attested: parseAttested(read('src', 'hinglish', 'attested.tsv')),
});

// Spellings Hindi accepts either way, which the sentences don't agree on:
// ँ or ं, a nukta or none, ये/यी or ए/ई after a vowel, न्/म् or ं before a consonant.
const relaxed = (word) => word
  .replace(/\u0901/g, '\u0902')
  .replace(/\u093C/g, '')
  .replace(/([\u093E-\u094C\u0905-\u0914])य([ेी])/g, (m, vowel, sign) => vowel + (sign === 'े' ? 'ए' : 'ई'))
  .replace(/[नम]्(?=[\u0915-\u0939])/g, '\u0902');

const words = runningText('test').filter(({ word, typed }) => /^[\u0900-\u097F]+$/.test(word) && /^[a-z]+$/i.test(typed));
const cache = new Map();
let first = 0;
let five = 0;
const started = performance.now();
for (const { word, typed } of words) {
  if (!cache.has(typed)) cache.set(typed, transliterator.suggest(typed, 5).map((s) => relaxed(s.text)));
  const list = cache.get(typed);
  if (list[0] === relaxed(word)) first += 1;
  if (list.includes(relaxed(word))) five += 1;
}
const pct = (n) => `${((100 * n) / words.length).toFixed(1)}%`;
console.log(`${words.length} words typed in running text (${cache.size} different typings, ${((performance.now() - started) / cache.size).toFixed(1)} ms each)`);
console.log(`Right word first: ${pct(first)}. Among the first five: ${pct(five)}.`);
