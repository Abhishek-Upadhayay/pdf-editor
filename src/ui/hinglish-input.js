import { hasDevanagari } from '../hinglish/devanagari.js';

/**
 * Hinglish typing in text boxes: Hindi words typed in English letters
 * become Devanagari. While a word is typed, its likely Hindi spellings show
 * under the text box. Space, Enter, Tab or punctuation puts the first one
 * (or the one picked with ↑ ↓ or a click) in place of the English letters.
 * Escape keeps the letters as typed, and Ctrl+Z undoes a change. Words in
 * capitals, such as EWS or NIC, stay as typed.
 *
 * It's on by itself for text in Hindi. A choice to turn it off there, or
 * on for other text, is remembered for the next text of that kind.
 */

const STORAGE_KEY = 'pdf-editor.hinglish';
const SUGGESTIONS = 4;
const LETTER = /[A-Za-z]/;

function loadPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    return { hindi: saved.hindi !== false, other: saved.other === true };
  } catch {
    return { hindi: true, other: false };
  }
}

function savePreferences(preferences) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Private browsing: the choice lasts for this visit.
  }
}

/** The run of English letters around the caret, if any. */
function wordAt(value, caret) {
  let start = caret;
  while (start > 0 && LETTER.test(value[start - 1])) start -= 1;
  let end = caret;
  while (end < value.length && LETTER.test(value[end])) end += 1;
  return start < end && start < caret ? { start, end, text: value.slice(start, end) } : null;
}

const isCapitals = (text) => text.length > 1 && text === text.toUpperCase();

/**
 * @param {object} options
 * @param {() => Promise<{ suggest: (typed: string, count: number) => Array<{ text: string }> }>} options.load
 *   - loads the transliterator (src/hinglish/index.js)
 * @param {(on: boolean) => void} [options.onChange] - the state for the text being edited changed
 */
export function createHinglishInput({ load, onChange }) {
  const preferences = loadPreferences();
  let engine = null;
  let loading = null;
  let input = null;
  let kind = 'other';
  let on = false;
  /** The English word being typed: { start, end, text }. */
  let word = null;
  /** A word kept in English with Escape: { start, text }. */
  let kept = null;
  /** Words finished before the word list had loaded: { box, start, end, text }. */
  let deferred = [];
  let options = [];
  let active = 0;

  const popup = document.createElement('div');
  popup.className = 'hinglish-popup';
  popup.id = 'hinglish-suggestions';
  popup.setAttribute('role', 'listbox');
  popup.setAttribute('aria-label', 'Hindi spellings');
  popup.hidden = true;
  const list = document.createElement('div');
  list.className = 'hinglish-options';
  const help = document.createElement('div');
  help.className = 'hinglish-help';
  const kbd = (key) => {
    const el = document.createElement('kbd');
    el.textContent = key;
    return el;
  };
  help.append(kbd('Space'), ' Hindi · ', kbd('↑'), kbd('↓'), ' other spellings · ', kbd('Esc'), ' keep English');
  popup.append(list, help);
  document.body.append(popup);

  function ensureEngine() {
    if (engine || loading) return;
    loading = load()
      .then((loaded) => {
        engine = loaded;
        convertDeferred();
        if (input && on) refresh();
      })
      .catch((error) => {
        console.warn('Hinglish typing is not available', error);
        loading = null;
      });
  }

  // ---------- Suggestions ----------

  function hide() {
    popup.hidden = true;
    options = [];
    input?.removeAttribute('aria-activedescendant');
    input?.setAttribute('aria-expanded', 'false');
  }

  function render() {
    list.replaceChildren(
      ...options.map((option, i) => {
        const item = document.createElement('div');
        item.className = 'hinglish-option';
        item.id = `hinglish-option-${i}`;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(i === active));
        item.dataset.index = String(i);
        item.lang = option.english ? 'en' : 'hi';
        item.textContent = option.text;
        if (option.english) {
          item.classList.add('is-english');
          const note = document.createElement('span');
          note.className = 'hinglish-note';
          note.textContent = ' (keep English)';
          item.append(note);
        }
        return item;
      }),
    );
    if (!engine) {
      const waiting = document.createElement('div');
      waiting.className = 'hinglish-option is-loading';
      waiting.textContent = 'Loading Hindi words…';
      list.append(waiting);
    }
    input.setAttribute('aria-activedescendant', options.length ? `hinglish-option-${active}` : '');
    input.setAttribute('aria-expanded', 'true');
    popup.hidden = false;
    place();
  }

  /** Under the text box, or above it near the bottom of the window. */
  function place() {
    const box = input.getBoundingClientRect();
    const height = popup.offsetHeight;
    const below = box.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, box.top - height - 6) : below;
    const left = Math.min(Math.max(8, box.left), window.innerWidth - popup.offsetWidth - 8);
    popup.style.top = `${Math.round(top)}px`;
    popup.style.left = `${Math.round(left)}px`;
  }

  /** Finds the English word at the caret and shows its Hindi spellings. */
  function refresh() {
    if (!input || !on || input.selectionStart !== input.selectionEnd) {
      word = null;
      hide();
      return;
    }
    word = wordAt(input.value, input.selectionStart);
    if (word && kept && kept.start === word.start && word.text.startsWith(kept.text)) word = null;
    if (word && isCapitals(word.text)) word = null;
    if (!word) {
      hide();
      return;
    }
    ensureEngine();
    const hindi = engine ? engine.suggest(word.text, SUGGESTIONS).map(({ text }) => ({ text })) : [];
    options = [...hindi, { text: word.text, english: true }];
    active = 0;
    render();
  }

  // ---------- Changing the text ----------

  /**
   * Replaces part of a text box's text the way typing would, so Ctrl+Z
   * undoes it. A text box no longer being edited is changed directly.
   */
  function replace(start, end, text, box = input) {
    const { selectionStart, selectionEnd } = box;
    const delta = text.length - (end - start);
    const shift = (position) => (position >= end ? position + delta : position > start ? start + text.length : position);
    const focused = document.activeElement === box;
    if (focused) box.setSelectionRange(start, end);
    const typed = focused && document.execCommand('insertText', false, text);
    if (!typed) {
      box.setRangeText(text, start, end, 'preserve');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (focused) box.setSelectionRange(shift(selectionStart), shift(selectionEnd));
  }

  /**
   * Puts option `index` in place of the English word being typed. Picking
   * the English letters (`explicit`) keeps them; before the word list has
   * loaded, the word is converted once it has.
   */
  function choose(index = active, { explicit = false } = {}) {
    const current = word;
    const option = options[index];
    word = null;
    hide();
    if (!current || !option) return;
    if (option.english) {
      if (!engine && !explicit) deferred.push({ box: input, ...current });
      else kept = { start: current.start, text: current.text };
      return;
    }
    if (input.value.slice(current.start, current.end) !== current.text) return;
    replace(current.start, current.end, option.text);
  }

  /** The English word being typed becomes Hindi, as the first suggestion. */
  function settle() {
    if (word) choose(0);
    else hide();
  }

  /**
   * Words finished while the word list loaded, in the text boxes they were
   * typed in (also if editing has ended), last first so positions hold.
   */
  function convertDeferred() {
    const words = deferred.sort((a, b) => b.start - a.start);
    deferred = [];
    for (const { box, start, end, text } of words) {
      const value = box.value;
      if (!box.isConnected || value.slice(start, end) !== text) continue;
      if (LETTER.test(value[start - 1] ?? '') || LETTER.test(value[end] ?? '')) continue;
      const best = engine.suggest(text, 1)[0];
      if (best) replace(start, end, best.text, box);
    }
  }

  // ---------- Events ----------

  function onInput(event) {
    if (event.isComposing) return;
    if (!event.inputType?.startsWith('insert') && !event.inputType?.startsWith('delete')) {
      hide();
      return;
    }
    // A new word, past a kept one, can be converted again.
    if (kept && (input.selectionStart <= kept.start || !LETTER.test(input.value[input.selectionStart - 1] ?? ''))) kept = null;
    refresh();
  }

  function onKeyDown(event) {
    if (event.isComposing || !on) return;
    const open = !popup.hidden && options.length > 0;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (open && plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      event.stopPropagation();
      active = (active + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
      render();
    } else if (open && plain && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault();
      event.stopPropagation();
      choose();
    } else if (open && event.key === 'Escape') {
      // Keep the English letters; a second Escape finishes editing.
      event.preventDefault();
      event.stopPropagation();
      choose(options.length - 1, { explicit: true });
    } else if (open && plain && event.key.length === 1 && !LETTER.test(event.key)) {
      // Space, punctuation or a digit ends the word; the key then types itself.
      choose();
    } else if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
      settle(); // editing is about to finish
    }
  }

  /** The caret left the word (arrow keys, a click): it becomes Hindi. */
  function onCaretMove() {
    if (!word || !input) return;
    const caret = input.selectionStart;
    if (caret < word.start || caret > word.end || input.selectionStart !== input.selectionEnd) settle();
  }

  function onKeyUp(event) {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) onCaretMove();
  }

  function onBlur() {
    settle();
  }

  // A press on a suggestion keeps the focus in the text box.
  popup.addEventListener('pointerdown', (event) => event.preventDefault());
  popup.addEventListener('click', (event) => {
    const item = event.target.closest('.hinglish-option');
    if (item?.dataset.index) choose(Number(item.dataset.index), { explicit: true });
  });

  const listeners = { input: onInput, keydown: onKeyDown, keyup: onKeyUp, mouseup: onCaretMove, blur: onBlur };

  return {
    /** Starts Hinglish typing in a text box that is being edited. */
    attach(textarea) {
      this.detach();
      input = textarea;
      kind = hasDevanagari(textarea.value) ? 'hindi' : 'other';
      on = preferences[kind];
      kept = null;
      input.setAttribute('aria-controls', popup.id);
      input.setAttribute('aria-autocomplete', 'list');
      for (const [type, listener] of Object.entries(listeners)) input.addEventListener(type, listener);
      if (on) ensureEngine();
      onChange?.(on);
    },

    /** Stops, putting any word being typed into Hindi. */
    detach() {
      if (!input) return;
      settle();
      for (const [type, listener] of Object.entries(listeners)) input.removeEventListener(type, listener);
      input.removeAttribute('aria-controls');
      input.removeAttribute('aria-autocomplete');
      input.removeAttribute('aria-expanded');
      input.removeAttribute('aria-activedescendant');
      input = null;
      word = null;
      hide();
    },

    /** Turns Hinglish typing on or off for this kind of text, and remembers it. */
    setEnabled(enabled, textKind = kind) {
      preferences[textKind] = enabled;
      savePreferences(preferences);
      if (textKind !== kind && input) return;
      on = enabled;
      if (on) {
        ensureEngine();
        if (input) refresh();
      } else {
        word = null;
        hide();
      }
      onChange?.(on);
    },

    /** Whether text of this kind (Hindi or not) is typed in Hinglish. */
    isEnabledFor(text) {
      return preferences[hasDevanagari(text) ? 'hindi' : 'other'];
    },

    get enabled() {
      return input ? on : null;
    },

    get kind() {
      return kind;
    },
  };
}
