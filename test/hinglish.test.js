import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { keysOf, typingProbability } from '../src/hinglish/channel.js';
import { fromPhones, hasDevanagari, toPhones } from '../src/hinglish/devanagari.js';
import { parseDictionary, typedSkeletons, wordSkeletons } from '../src/hinglish/dictionary.js';
import { createTransliterator, parseAttested } from '../src/hinglish/transliterate.js';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const { model } = JSON.parse(read('../src/hinglish/typing-model.json'));
const attested = parseAttested(read('../src/hinglish/attested.tsv'));

describe('Hindi words as sounds', () => {
  it('splits words into consonants, vowels, schwas and nasals, and back', () => {
    expect(toPhones('नमस्ते')).toEqual(['न', 'ə', 'म', 'ə', 'स', 'त', 'ए']);
    expect(toPhones('हैं')).toEqual(['ह', 'ऐ', 'ं']);
    expect(toPhones('क्षेत्र')).toEqual(['क्ष', 'ए', 'त', 'र', 'ə']);
    for (const word of ['नमस्ते', 'लड़का', 'अच्छा', 'ज्ञान', 'संबंध', 'कृपया', 'दुःख', 'गई', 'क़लम', 'प्रधानाध्यापक', 'हाँ']) {
      expect(fromPhones(toPhones(word))).toBe(word.normalize('NFC'));
    }
  });

  it('turns down what isn\'t a Devanagari word', () => {
    expect(toPhones('hello')).toBe(null);
    expect(toPhones('नमस्ते!')).toBe(null);
    expect(hasDevanagari('Total: कुल')).toBe(true);
    expect(hasDevanagari('Total')).toBe(false);
  });

  it('knows which schwas Hindi doesn\'t pronounce (Ohala\'s rule)', () => {
    // समझना is "samajhna": the schwa after झ goes, the one after म stays.
    expect(keysOf(toPhones('समझना'))).toEqual(['स', 'ə', 'म', 'ə', 'झ', 'ə|d', 'न', 'आ|f']);
    expect(keysOf(toPhones('कमल'))).toEqual(['क', 'ə', 'म', 'ə', 'ल', 'ə|f']);
    expect(keysOf(toPhones('अपनी'))).toEqual(['अ', 'प', 'ə|d', 'न', 'ई|f']);
  });
});

describe('the typing model', () => {
  const p = (word, typed) => typingProbability(model, toPhones(word), typed);

  it('gives every sound a distribution over its spellings', () => {
    for (const table of Object.values(model)) {
      const sum = Object.values(table).reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 2);
    }
  });

  it('expects the usual typings, and not others', () => {
    expect(p('नमस्ते', 'namaste')).toBeGreaterThan(0.1);
    expect(p('धन्यवाद', 'dhanyavad')).toBeGreaterThan(p('धन्यवाद', 'dhanyavaad'));
    expect(p('अच्छा', 'accha')).toBeGreaterThan(0);
    expect(p('अच्छा', 'achha')).toBeGreaterThan(0);
    expect(p('नमस्ते', 'hello')).toBe(0);
  });
});

describe('finding words by their consonants', () => {
  const matches = (typed, word) => typedSkeletons(typed).some((s) => wordSkeletons(toPhones(word)).includes(s));

  it('files spelling variants together', () => {
    expect(matches('namaste', 'नमस्ते')).toBe(true);
    expect(matches('namastey', 'नमस्ते')).toBe(true);
    expect(matches('accha', 'अच्छा')).toBe(true);
    expect(matches('achha', 'अच्छा')).toBe(true);
    expect(matches('nahi', 'नहीं')).toBe(true);
    expect(matches('nahin', 'नहीं')).toBe(true);
    expect(matches('sambandh', 'संबंध')).toBe(true);
    expect(matches('ladka', 'लड़का')).toBe(true);
    expect(matches('larka', 'लड़का')).toBe(true);
    expect(matches('shiksha', 'शिक्षा')).toBe(true);
  });

  it('reads English spellings of borrowed words', () => {
    expect(matches('police', 'पुलिस')).toBe(true);
    expect(matches('college', 'कॉलेज')).toBe(true);
    expect(matches('match', 'मैच')).toBe(true);
    expect(matches('company', 'कंपनी')).toBe(true);
  });
});

describe('Hinglish to Hindi', () => {
  // A small dictionary: frequencies per billion words.
  const dictionary = parseDictionary(
    [
      ['है', 39000000], ['में', 26800000], ['नहीं', 9000000], ['कम', 400000], ['काम', 400000],
      ['मैं', 3000000], ['नमस्ते', 2000], ['धन्यवाद', 20000], ['शिक्षा', 60000], ['मेरा', 400000],
      ['नाम', 300000], ['आप', 3000000], ['कैसे', 300000], ['हो', 2000000], ['क्या', 4000000],
    ].map(([word, frequency]) => `${word}\t${frequency}`).join('\n'),
  );
  const t = createTransliterator({ dictionary, model, attested });
  const first = (typed) => t.suggest(typed, 5)[0]?.text;

  it('turns typed words into the Hindi words they stand for', () => {
    expect(first('namaste')).toBe('नमस्ते');
    expect(first('Namaste')).toBe('नमस्ते');
    expect(first('dhanyawad')).toBe('धन्यवाद');
    expect(first('shiksha')).toBe('शिक्षा');
    expect(['mera', 'naam', 'kya', 'aap', 'kaise', 'ho'].map(first)).toEqual(['मेरा', 'नाम', 'क्या', 'आप', 'कैसे', 'हो']);
  });

  it('tells words apart by their vowels', () => {
    // Equally common: the typing decides.
    expect(first('kam')).toBe('कम');
    expect(first('kaam')).toBe('काम');
    expect(first('mein')).toBe('में');
    expect(first('nahi')).toBe('नहीं');
  });

  it('spells out words the dictionary doesn\'t have', () => {
    const names = t.suggest('manoj', 5).map((s) => s.text);
    expect(names).toContain('मनोज');
    expect(t.suggest('manoj', 5)[0].known).toBe(false);
    expect(t.suggest('qwrtzx', 5).length).toBeGreaterThan(0);
  });

  it('knows English spellings people use', () => {
    expect(attested.get('delhi')?.map((a) => a.word)).toContain('दिल्ली');
    expect(t.suggest('delhi', 5).map((s) => s.text)).toContain('दिल्ली');
  });
});

const wordList = fileURLToPath(new URL('../public/hinglish/hi-words.tsv', import.meta.url));

describe.runIf(existsSync(wordList))('Hinglish to Hindi with the full word list', () => {
  const office = read('../src/hinglish/office-words.txt').split('\n').filter((l) => l && !l.startsWith('#'));
  const dictionary = parseDictionary(`${readFileSync(wordList, 'utf8')}\n${office.map((w) => `${w}\t2000`).join('\n')}`);
  const t = createTransliterator({ dictionary, model, attested });
  const cases = read('./fixtures/hinglish-words.txt').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t'));

  it('gets words of an office letter and everyday words right', () => {
    let top1 = 0;
    let top5 = 0;
    const wrong = [];
    for (const [typed, expected] of cases) {
      const accepted = expected.split('/');
      const list = t.suggest(typed, 5).map((s) => s.text);
      if (accepted.includes(list[0])) top1 += 1;
      else wrong.push(`${typed} -> ${list[0]}`);
      if (list.some((w) => accepted.includes(w))) top5 += 1;
    }
    expect(top1 / cases.length, wrong.join(', ')).toBeGreaterThanOrEqual(0.95);
    expect(top5 / cases.length).toBeGreaterThanOrEqual(0.99);
  });

  it('is quick enough to keep up with typing', () => {
    t.suggest('a');
    const started = performance.now();
    for (const [typed] of cases) t.suggest(typed, 5);
    expect((performance.now() - started) / cases.length).toBeLessThan(15);
  });
});
