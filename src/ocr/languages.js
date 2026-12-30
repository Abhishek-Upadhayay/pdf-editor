/**
 * The languages text in images can be read in (Tesseract OCR models), with
 * the script each is written in. Which ones are actually available depends
 * on the build: see scripts/prepare-assets.mjs and /tesseract/languages.json.
 */

/** code -> [English name, script] */
const TABLE = {
  afr: ['Afrikaans', 'Latin'],
  amh: ['Amharic', 'Ethiopic'],
  ara: ['Arabic', 'Arabic'],
  asm: ['Assamese', 'Bengali'],
  aze: ['Azerbaijani', 'Latin'],
  aze_cyrl: ['Azerbaijani (Cyrillic)', 'Cyrillic'],
  bel: ['Belarusian', 'Cyrillic'],
  ben: ['Bengali', 'Bengali'],
  bod: ['Tibetan', 'Tibetan'],
  bos: ['Bosnian', 'Latin'],
  bre: ['Breton', 'Latin'],
  bul: ['Bulgarian', 'Cyrillic'],
  cat: ['Catalan', 'Latin'],
  ceb: ['Cebuano', 'Latin'],
  ces: ['Czech', 'Latin'],
  chi_sim: ['Chinese (Simplified)', 'Han'],
  chi_tra: ['Chinese (Traditional)', 'Han'],
  chr: ['Cherokee', 'Cherokee'],
  cos: ['Corsican', 'Latin'],
  cym: ['Welsh', 'Latin'],
  dan: ['Danish', 'Latin'],
  deu: ['German', 'Latin'],
  div: ['Dhivehi', 'Thaana'],
  dzo: ['Dzongkha', 'Tibetan'],
  ell: ['Greek', 'Greek'],
  eng: ['English', 'Latin'],
  enm: ['Middle English', 'Latin'],
  epo: ['Esperanto', 'Latin'],
  est: ['Estonian', 'Latin'],
  eus: ['Basque', 'Latin'],
  fao: ['Faroese', 'Latin'],
  fas: ['Persian', 'Arabic'],
  fil: ['Filipino', 'Latin'],
  fin: ['Finnish', 'Latin'],
  fra: ['French', 'Latin'],
  frk: ['German (Fraktur)', 'Latin'],
  frm: ['Middle French', 'Latin'],
  fry: ['Western Frisian', 'Latin'],
  gla: ['Scottish Gaelic', 'Latin'],
  gle: ['Irish', 'Latin'],
  glg: ['Galician', 'Latin'],
  grc: ['Ancient Greek', 'Greek'],
  guj: ['Gujarati', 'Gujarati'],
  hat: ['Haitian Creole', 'Latin'],
  heb: ['Hebrew', 'Hebrew'],
  hin: ['Hindi', 'Devanagari'],
  hrv: ['Croatian', 'Latin'],
  hun: ['Hungarian', 'Latin'],
  hye: ['Armenian', 'Armenian'],
  iku: ['Inuktitut', 'Canadian Aboriginal'],
  ind: ['Indonesian', 'Latin'],
  isl: ['Icelandic', 'Latin'],
  ita: ['Italian', 'Latin'],
  ita_old: ['Old Italian', 'Latin'],
  jav: ['Javanese', 'Latin'],
  jpn: ['Japanese', 'Japanese'],
  kan: ['Kannada', 'Kannada'],
  kat: ['Georgian', 'Georgian'],
  kat_old: ['Old Georgian', 'Georgian'],
  kaz: ['Kazakh', 'Cyrillic'],
  khm: ['Khmer', 'Khmer'],
  kir: ['Kyrgyz', 'Cyrillic'],
  kmr: ['Kurdish (Kurmanji)', 'Latin'],
  kor: ['Korean', 'Hangul'],
  lao: ['Lao', 'Lao'],
  lat: ['Latin', 'Latin'],
  lav: ['Latvian', 'Latin'],
  lit: ['Lithuanian', 'Latin'],
  ltz: ['Luxembourgish', 'Latin'],
  mal: ['Malayalam', 'Malayalam'],
  mar: ['Marathi', 'Devanagari'],
  mkd: ['Macedonian', 'Cyrillic'],
  mlt: ['Maltese', 'Latin'],
  mon: ['Mongolian', 'Cyrillic'],
  mri: ['Māori', 'Latin'],
  msa: ['Malay', 'Latin'],
  mya: ['Burmese', 'Myanmar'],
  nep: ['Nepali', 'Devanagari'],
  nld: ['Dutch', 'Latin'],
  nor: ['Norwegian', 'Latin'],
  oci: ['Occitan', 'Latin'],
  ori: ['Odia', 'Oriya'],
  pan: ['Punjabi', 'Gurmukhi'],
  pol: ['Polish', 'Latin'],
  por: ['Portuguese', 'Latin'],
  pus: ['Pashto', 'Arabic'],
  que: ['Quechua', 'Latin'],
  ron: ['Romanian', 'Latin'],
  rus: ['Russian', 'Cyrillic'],
  san: ['Sanskrit', 'Devanagari'],
  sin: ['Sinhala', 'Sinhala'],
  slk: ['Slovak', 'Latin'],
  slv: ['Slovenian', 'Latin'],
  snd: ['Sindhi', 'Arabic'],
  spa: ['Spanish', 'Latin'],
  spa_old: ['Old Spanish', 'Latin'],
  sqi: ['Albanian', 'Latin'],
  srp: ['Serbian (Cyrillic)', 'Cyrillic'],
  srp_latn: ['Serbian (Latin)', 'Latin'],
  sun: ['Sundanese', 'Latin'],
  swa: ['Swahili', 'Latin'],
  swe: ['Swedish', 'Latin'],
  syr: ['Syriac', 'Syriac'],
  tam: ['Tamil', 'Tamil'],
  tat: ['Tatar', 'Cyrillic'],
  tel: ['Telugu', 'Telugu'],
  tgk: ['Tajik', 'Cyrillic'],
  tha: ['Thai', 'Thai'],
  tir: ['Tigrinya', 'Ethiopic'],
  ton: ['Tongan', 'Latin'],
  tur: ['Turkish', 'Latin'],
  uig: ['Uyghur', 'Arabic'],
  ukr: ['Ukrainian', 'Cyrillic'],
  urd: ['Urdu', 'Arabic'],
  uzb: ['Uzbek', 'Latin'],
  uzb_cyrl: ['Uzbek (Cyrillic)', 'Cyrillic'],
  vie: ['Vietnamese', 'Latin'],
  yid: ['Yiddish', 'Hebrew'],
  yor: ['Yoruba', 'Latin'],
};

/** Every language the editor knows about, sorted by name. */
export const LANGUAGES = Object.freeze(
  Object.entries(TABLE)
    .map(([code, [name, script]]) => Object.freeze({ code, name, script }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en')),
);

const BY_CODE = new Map(LANGUAGES.map((language) => [language.code, language]));

export const languageByCode = (code) => BY_CODE.get(code) ?? null;

/** "Hindi", or the code itself for unknown languages. */
export const languageName = (code) => BY_CODE.get(code)?.name ?? code;

const RTL_SCRIPTS = new Set(['Arabic', 'Hebrew', 'Syriac', 'Thaana']);

/**
 * Orders languages the way Tesseract reads mixed text best: right-to-left
 * languages first; otherwise Latin-script languages first. In tests,
 * "eng+hin" read the digits in Hindi text correctly where "hin+eng" lost
 * them, while "eng+ara" dropped a line of Arabic that "ara+eng" kept.
 */
export function orderForRecognition(codes) {
  const unique = [...new Set(codes)].filter((code) => BY_CODE.has(code));
  const rank = (code) => {
    const { script } = BY_CODE.get(code);
    if (RTL_SCRIPTS.has(script)) return 0;
    return script === 'Latin' ? 1 : 2;
  };
  return unique
    .map((code, index) => ({ code, index }))
    .sort((a, b) => rank(a.code) - rank(b.code) || a.index - b.index)
    .map(({ code }) => code);
}

// ---------- Browser languages ----------

/** BCP 47 language (and a few script/region forms) -> Tesseract code. */
const FROM_BCP47 = {
  af: 'afr', am: 'amh', ar: 'ara', as: 'asm', az: 'aze', be: 'bel', bn: 'ben', bo: 'bod', bs: 'bos',
  br: 'bre', bg: 'bul', ca: 'cat', ceb: 'ceb', cs: 'ces', chr: 'chr', co: 'cos', cy: 'cym', da: 'dan',
  de: 'deu', dv: 'div', dz: 'dzo', el: 'ell', en: 'eng', eo: 'epo', et: 'est', eu: 'eus', fo: 'fao',
  fa: 'fas', fil: 'fil', tl: 'fil', fi: 'fin', fr: 'fra', fy: 'fry', gd: 'gla', ga: 'gle', gl: 'glg',
  gu: 'guj', ht: 'hat', he: 'heb', iw: 'heb', hi: 'hin', hr: 'hrv', hu: 'hun', hy: 'hye', iu: 'iku',
  id: 'ind', in: 'ind', is: 'isl', it: 'ita', jv: 'jav', ja: 'jpn', kn: 'kan', ka: 'kat', kk: 'kaz',
  km: 'khm', ky: 'kir', ku: 'kmr', kmr: 'kmr', ko: 'kor', lo: 'lao', la: 'lat', lv: 'lav', lt: 'lit',
  lb: 'ltz', ml: 'mal', mr: 'mar', mk: 'mkd', mt: 'mlt', mn: 'mon', mi: 'mri', ms: 'msa', my: 'mya',
  ne: 'nep', nl: 'nld', no: 'nor', nb: 'nor', nn: 'nor', oc: 'oci', or: 'ori', pa: 'pan', pl: 'pol',
  pt: 'por', ps: 'pus', qu: 'que', ro: 'ron', ru: 'rus', sa: 'san', si: 'sin', sk: 'slk', sl: 'slv',
  sd: 'snd', es: 'spa', sq: 'sqi', sr: 'srp', su: 'sun', sw: 'swa', sv: 'swe', syr: 'syr', ta: 'tam',
  tt: 'tat', te: 'tel', tg: 'tgk', th: 'tha', ti: 'tir', to: 'ton', tr: 'tur', ug: 'uig', uk: 'ukr',
  ur: 'urd', uz: 'uzb', vi: 'vie', yi: 'yid', yo: 'yor',
};

/** The Tesseract language for a BCP 47 tag such as "hi-IN" or "zh-TW", or null. */
export function languageForLocale(tag) {
  let locale;
  try {
    locale = new Intl.Locale(tag).maximize();
  } catch {
    return null;
  }
  const { language, script, region } = locale;
  if (language === 'zh') return script === 'Hant' || ['TW', 'HK', 'MO'].includes(region) ? 'chi_tra' : 'chi_sim';
  if (language === 'sr' && script === 'Latn') return 'srp_latn';
  if (language === 'uz' && script === 'Cyrl') return 'uzb_cyrl';
  if (language === 'az' && script === 'Cyrl') return 'aze_cyrl';
  return FROM_BCP47[language] ?? null;
}

/** The most used language not written in Latin letters, by country. */
const REGION_LANGUAGE = {
  IN: 'hin', PK: 'urd', BD: 'ben', NP: 'nep', LK: 'sin', BT: 'dzo', MV: 'div', CN: 'chi_sim', SG: 'chi_sim',
  TW: 'chi_tra', HK: 'chi_tra', MO: 'chi_tra', JP: 'jpn', KR: 'kor', RU: 'rus', BY: 'bel', UA: 'ukr', KZ: 'kaz',
  KG: 'kir', TJ: 'tgk', BG: 'bul', RS: 'srp', MK: 'mkd', GR: 'ell', CY: 'ell', IL: 'heb', IR: 'fas', AF: 'pus',
  SA: 'ara', AE: 'ara', EG: 'ara', IQ: 'ara', JO: 'ara', KW: 'ara', LB: 'ara', LY: 'ara', MA: 'ara', OM: 'ara',
  QA: 'ara', SY: 'ara', TN: 'ara', YE: 'ara', DZ: 'ara', BH: 'ara', SD: 'ara', PS: 'ara', TH: 'tha', LA: 'lao',
  KH: 'khm', MM: 'mya', ET: 'amh', ER: 'tir', AM: 'hye', GE: 'kat', MN: 'mon',
};

/** A language people in the browser's region often write, besides English. */
export function languageForRegion(tag) {
  try {
    return REGION_LANGUAGE[new Intl.Locale(tag).maximize().region] ?? null;
  } catch {
    return null;
  }
}

/** Tesseract languages for the browser's preferred languages, in order. */
export function languagesForLocales(tags = []) {
  return [...new Set(tags.map(languageForLocale).filter(Boolean))];
}

// ---------- Scripts found by orientation and script detection ----------

/** The usual language for each script Tesseract's script detection reports. */
const SCRIPT_DEFAULT = {
  Latin: 'eng', Cyrillic: 'rus', Greek: 'ell', Arabic: 'ara', Hebrew: 'heb', Devanagari: 'hin',
  Bengali: 'ben', Gurmukhi: 'pan', Gujarati: 'guj', Oriya: 'ori', Tamil: 'tam', Telugu: 'tel',
  Kannada: 'kan', Malayalam: 'mal', Sinhala: 'sin', Thai: 'tha', Lao: 'lao', Khmer: 'khm',
  Myanmar: 'mya', Tibetan: 'bod', Georgian: 'kat', Armenian: 'hye', Ethiopic: 'amh', Hangul: 'kor',
  Korean: 'kor', Han: 'chi_sim', Japanese: 'jpn', Hiragana: 'jpn', Katakana: 'jpn', Syriac: 'syr',
  Thaana: 'div', Cherokee: 'chr', Canadian_Aboriginal: 'iku', Fraktur: 'frk',
};

/** Script names in this table use spaces; Tesseract's use underscores. */
const scriptOf = (code) => BY_CODE.get(code)?.script.replace(/ /g, '_');

/**
 * The language to read a detected script in: one of the user's languages
 * written in that script if there is one (Marathi rather than Hindi for a
 * Marathi speaker), otherwise the script's usual language.
 * @param {string} script - as Tesseract reports it, e.g. "Devanagari"
 * @param {string[]} preferred - Tesseract codes, most preferred first
 */
export function languageForScript(script, preferred = []) {
  if (!script || script === 'Common') return null;
  const scriptName = script === 'Korean' ? 'Hangul' : ['Hiragana', 'Katakana'].includes(script) ? 'Japanese' : script;
  const fromUser = preferred.find((code) => scriptOf(code) === scriptName);
  return fromUser ?? SCRIPT_DEFAULT[script] ?? null;
}
