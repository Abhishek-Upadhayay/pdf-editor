/**
 * How likely a sequence of Hindi sounds is as a word: a 4-gram model over
 * phones (see devanagari.js), with Witten-Bell smoothing, learned from the
 * dictionary's words. It ranks spellings of words the dictionary doesn't
 * have, such as names: "dwivedi" is more likely द्विवेदी than द्वीवेडी.
 */

const ORDER = 4;
const START = '^';
const END = '$';

/**
 * @param {Iterable<{ phones: string[], weight: number }>} words
 */
export function trainPhoneModel(words) {
  // counts.get(context) = { total, next: Map(phone -> count) }, for contexts of 0..ORDER-1 phones.
  const counts = new Map();
  const add = (context, phone, weight) => {
    let entry = counts.get(context);
    if (!entry) {
      entry = { total: 0, next: new Map() };
      counts.set(context, entry);
    }
    entry.total += weight;
    entry.next.set(phone, (entry.next.get(phone) ?? 0) + weight);
  };
  let vocabulary = new Set();
  for (const { phones, weight } of words) {
    const sequence = [START, ...phones, END];
    for (let i = 1; i < sequence.length; i++) {
      vocabulary.add(sequence[i]);
      for (let n = 0; n < ORDER && i - n >= 0; n++) add(sequence.slice(i - n, i).join(' '), sequence[i], weight);
    }
  }
  const uniform = 1 / (vocabulary.size + 1);
  vocabulary = null;

  /** P(phone | context), interpolated down to the uniform distribution. */
  function probability(history, phone) {
    let p = uniform;
    for (let n = 0; n < ORDER && n <= history.length; n++) {
      const entry = counts.get(history.slice(history.length - n).join(' '));
      if (!entry) break;
      // Witten-Bell: how often this context was followed by something new.
      const lambda = entry.total / (entry.total + entry.next.size);
      p = lambda * ((entry.next.get(phone) ?? 0) / entry.total) + (1 - lambda) * p;
    }
    return p;
  }

  return {
    /** log P(phone | the phones before it), with "^" at the start of a word. */
    logNext(history, phone) {
      return Math.log(probability(history.slice(-(ORDER - 1)), phone));
    },
    /** log P(word), from start to end. */
    logWord(phones) {
      const sequence = [START, ...phones, END];
      let total = 0;
      for (let i = 1; i < sequence.length; i++) total += Math.log(probability(sequence.slice(Math.max(0, i - ORDER + 1), i), sequence[i]));
      return total;
    },
    START,
    END,
  };
}
