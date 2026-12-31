// Learns how people type Hindi in Latin letters ("Hinglish"), from the
// Dakshina dataset (scripts/dakshina.mjs): its romanization lexicon
// (44,204 Hindi words with what native speakers typed for them) and the
// development half of its romanized sentences (68,529 words as typed in
// running text). The test half is kept for scripts/evaluate-hinglish.mjs.
//
// Writes src/hinglish/typing-model.json (how each sound is typed) and
// src/hinglish/attested.tsv (spellings people use that the model
// underrates, mostly English spellings of borrowed words). The app
// doesn't need this script to run or build.
//
//   node scripts/train-hinglish.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allContexts, spellingsOf, typingProbability } from '../src/hinglish/channel.js';
import { toPhones } from '../src/hinglish/devanagari.js';
import { lexicon, runningText } from './dakshina.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const rows = [...lexicon(), ...runningText('dev')]
  .map(({ word, typed, count }) => ({ word, phones: toPhones(word), typed: typed.toLowerCase(), count }))
  .filter(({ word, phones, typed }) => phones && /^[\u0900-\u097F]+$/.test(word) && /^[a-z]+$/.test(typed));
console.log(`${rows.length} typed words`);

// Start from a guess that favors each phone's usual spelling, then improve
// it with expectation maximization over the ways to split each typing.
let model = {};
for (const key of allContexts()) {
  const spellings = spellingsOf(key);
  model[key] = Object.fromEntries(spellings.map((s, i) => [s, (spellings.length - i) / ((spellings.length * (spellings.length + 1)) / 2)]));
}
const SMOOTHING = 0.5;
const total = rows.reduce((n, r) => n + r.count, 0);
for (let round = 1; round <= 12; round++) {
  const counts = {};
  let explained = 0;
  for (const { phones, typed, count } of rows) {
    const p = typingProbability(model, phones, typed, (key, spelling, weight) => {
      counts[key] ??= {};
      counts[key][spelling] = (counts[key][spelling] ?? 0) + weight * count;
    });
    if (p > 0) explained += count;
  }
  const next = {};
  for (const key of allContexts()) {
    const spellings = spellingsOf(key);
    const sum = spellings.reduce((n, s) => n + (counts[key]?.[s] ?? 0) + SMOOTHING, 0);
    next[key] = Object.fromEntries(spellings.map((s) => [s, ((counts[key]?.[s] ?? 0) + SMOOTHING) / sum]));
  }
  model = next;
  if (round % 4 === 0) console.log(`round ${round}: ${((100 * explained) / total).toFixed(1)}% of typings explained`);
}
const rounded = Object.fromEntries(
  Object.entries(model).map(([key, table]) => [key, Object.fromEntries(Object.entries(table).map(([s, p]) => [s, Number(p.toPrecision(4))]))]),
);
const modelPath = join(root, 'src', 'hinglish', 'typing-model.json');
writeFileSync(modelPath, `${JSON.stringify({ source: 'Dakshina dataset v1.0 (Google Research), Hindi: lexicon (train) and romanized sentences (dev). CC BY-SA 4.0', model: rounded }, null, 1)}\n`);

// Spellings typed at least twice that the model gives under a tenth of
// the share people actually used.
const byWord = new Map();
for (const { word, typed, count } of rows) {
  if (!byWord.has(word)) byWord.set(word, new Map());
  byWord.get(word).set(typed, (byWord.get(word).get(typed) ?? 0) + count);
}
const attested = [];
for (const [word, typings] of byWord) {
  const all = [...typings.values()].reduce((a, b) => a + b, 0);
  const phones = toPhones(word);
  for (const [typed, count] of typings) {
    const share = count / all;
    if (count >= 2 && share > 10 * typingProbability(rounded, phones, typed)) attested.push([typed, word, Number(share.toPrecision(2))]);
  }
}
attested.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
const attestedPath = join(root, 'src', 'hinglish', 'attested.tsv');
const notice = '# Typed spelling, Hindi word, share of its typings. From the Dakshina dataset (Google Research), CC BY-SA 4.0.';
writeFileSync(attestedPath, `${notice}\n${attested.map((row) => row.join('\t')).join('\n')}\n`);
console.log(`Wrote ${modelPath} and ${attestedPath} (${attested.length} spellings)`);
