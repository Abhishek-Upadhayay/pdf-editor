// The Hindi part of the Dakshina dataset (Google Research, CC BY-SA 4.0,
// https://github.com/google-research-datasets/dakshina): what native
// speakers typed in Latin letters for Hindi words and sentences. Used to
// train and measure Hinglish typing; the app doesn't need it.
//
// The dataset is one 2 GB tar file. Only its start is read, for the Hindi
// files, which are kept in node_modules/.cache/dakshina.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATASET = 'https://storage.googleapis.com/gresearch/dakshina/dakshina_dataset_v1.0.tar';
const BASE = 'dakshina_dataset_v1.0/hi';
const FILES = {
  lexicon: `${BASE}/lexicons/hi.translit.sampled.train.tsv`,
  aligned: `${BASE}/romanized/hi.romanized.rejoined.aligned.cased_nopunct.tsv`,
  dev: `${BASE}/romanized/hi.romanized.rejoined.dev.native.txt`,
  test: `${BASE}/romanized/hi.romanized.rejoined.test.native.txt`,
};
const dir = join(root, 'node_modules', '.cache', 'dakshina');

function read(name) {
  if (!Object.values(FILES).every((file) => existsSync(join(dir, file)))) {
    mkdirSync(dir, { recursive: true });
    console.log('Reading the Hindi files of the Dakshina dataset…');
    const members = Object.values(FILES).map((f) => `"${f}"`).join(' ');
    execSync(`curl -sf "${DATASET}" | tar -x --occurrence=1 -C "${dir}" ${members}`, { stdio: 'inherit', shell: '/bin/sh' });
  }
  return readFileSync(join(dir, FILES[name]), 'utf8');
}

/** Hindi word, what someone typed for it, and how many people did. */
export function lexicon() {
  return read('lexicon').trim().split('\n').map((line) => line.split('\t')).map(([word, typed, count]) => ({ word: word.normalize('NFC'), typed, count: Number(count) }));
}

/**
 * Every word of the romanized Wikipedia sentences, in order, with what was
 * typed for it: the development half ("dev") or the test half ("test").
 */
export function runningText(split) {
  const clean = (line) => line.replace(/[।,.?!;:"“”()[\]\-–—']/g, ' ').split(/\s+/).filter(Boolean).join(' ');
  const sentences = new Set(read(split).trim().split('\n').map(clean));
  const pairs = [];
  let sentence = [];
  for (const line of read('aligned').trim().split('\n')) {
    const [word, typed] = line.split('\t');
    if (word !== '</s>') {
      sentence.push({ word: word.normalize('NFC'), typed, count: 1 });
      continue;
    }
    if (sentences.has(sentence.map((w) => w.word).join(' '))) pairs.push(...sentence);
    sentence = [];
  }
  return pairs;
}
