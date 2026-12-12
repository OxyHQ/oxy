// @ts-check
/**
 * Writes `lib/OxyCore/PersonNameTables.bloom`: the character classes of a person's name
 * (`lib/OxyCore/PersonName.bloom`), as code-point tables a Bloom module can read on every
 * backend (TypeScript on the web, the API and Hermes; Kotlin; Swift). Bloom has no Unicode
 * properties of its own, so the properties are resolved here, once, and committed.
 *
 *   cd packages/core && bun run generate:person-name
 *
 * then `bun run bloom` (scripts/bloom.mjs) to compile the module into `src/bloom`.
 *
 * Properties come from regexpu-core's pinned Unicode tables (the same transform Babel uses to
 * lower `\p{…}` for Hermes), so the property half is deterministic per regexpu-core version.
 * Compatibility forms are found with `String.prototype.normalize('NFKC')` of the running Node
 * (`process.versions.unicode` is printed in the header).
 *
 * THE RULE (owner, 2026-12-12): a person's name is a real name. It holds letters of any living
 * script, the marks those scripts need on a letter, spaces, the hyphen, the apostrophe and the
 * period, and nothing else: no emoji, digits, symbols, other punctuation, or invisible
 * characters. The classes:
 *
 *   LETTER     General_Category L of a script real names are written in (LIVING_SCRIPTS),
 *              minus modifier letters (Lm: `ᶜ ʸ ⁿ ⁱ`), minus letters with a compatibility
 *              decomposition (superscripts, small capitals, Mathematical Alphanumeric
 *              "fancy fonts", fullwidth and halfwidth forms, ligatures, presentation forms),
 *              minus default-ignorable letters (the Hangul fillers, which draw nothing) and the
 *              two swastika ideographs. Each exception added back below is one a real
 *              orthography needs.
 *   MARK       Mn / Mc, minus variation selectors and other default-ignorables, the marks made
 *              for symbols (U+20D0–20FF) and the overlay / underline marks of "fancy text"
 *              (`B̶e̶n̶`, `B̲e̲n̲`). Only on a letter, never twice the same in a row, at most
 *              MAX_MARKS_PER_LETTER on one letter and MAX_GENERIC_MARKS_PER_LETTER of them
 *              from the Inherited script (the generic diacritics zalgo stacks).
 *   SPACE      Zs (never a tab or a line break), minus U+1680 OGHAM SPACE MARK, which draws a dash.
 *   APOSTROPHE ' ’ ʻ ʼ  (ʻ is the Hawaiian ʻokina, ʼ the Ukrainian apostrophe; both Lm, kept as
 *              apostrophes).
 *   SEPARATOR  - ‐ ‑ · ־ ֊ ་ ゠ ・  only between two letters (`Jean-Luc`, `お坐・エガード`).
 *   PERIOD     .  only after a letter (`J. R. R. Tolkien`).
 *   JOINER     ZWNJ / ZWJ only inside a word of a script that shapes with them (Persian,
 *              Sinhala `ශ්‍රී`, the Brahmic scripts), never between emoji.
 */

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import rewritePattern from 'regexpu-core';

const REGEXPU_VERSION = createRequire(import.meta.url)('regexpu-core/package.json').version;

const OUT_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'lib',
  'OxyCore',
  'PersonNameTables.bloom',
);

/**
 * The scripts real names are written in: UTS #39 Table 4 (Recommended), plus Cherokee and
 * Mongolian, both in real modern name use. The Limited Use scripts are left out on evidence: on
 * Oxy their letters are decoration, not names (`ꨄ` Cham, `ᰔ` Lepcha, `ꕥ` Vai, `ᯓ ᯅ` Batak,
 * `ꫂ` Tai Viet, `ᨒ` Buginese, `ᥫ` Tai Le, as in `Miguel de Icaza ᯅ`), and historic scripts
 * (Runic, Egyptian hieroglyphs `𓂀`, cuneiform) never are a name.
 */
const LIVING_SCRIPTS = [
  'Latin',
  'Greek',
  'Cyrillic',
  'Armenian',
  'Hebrew',
  'Arabic',
  'Thaana',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Thai',
  'Lao',
  'Tibetan',
  'Myanmar',
  'Georgian',
  'Hangul',
  'Ethiopic',
  'Khmer',
  'Hiragana',
  'Katakana',
  'Bopomofo',
  'Han',
  'Cherokee',
  'Mongolian',
];

/** Scripts whose words shape with ZWNJ / ZWJ: cursive joining and the Brahmic conjuncts. */
const JOINING_SCRIPTS = [
  'Arabic',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Myanmar',
  'Khmer',
];

/** Modifier letters (Lm) that are ordinary letters of their orthography, not superscripts. */
const MODIFIER_LETTERS_KEPT = [
  [0x0e46, 0x0e46, 'Thai mai yamok ๆ'],
  [0x0ec6, 0x0ec6, 'Lao ko la ໆ'],
  [0x17d7, 0x17d7, 'Khmer lek too ៗ'],
  [0x1843, 0x1843, 'Mongolian todo long vowel sign ᡃ'],
  [0x3005, 0x3005, 'ideographic iteration mark 々 (佐々木)'],
  [0x303b, 0x303b, 'vertical ideographic iteration mark 〻'],
  [0x309d, 0x309e, 'hiragana iteration marks ゝ ゞ (みすゞ)'],
  [0x30fc, 0x30fc, 'katakana-hiragana prolonged sound mark ー (ジョージ)'],
  [0x30fd, 0x30fe, 'katakana iteration marks ヽ ヾ'],
  [0xa9e6, 0xa9e6, 'Myanmar Shan reduplication ꧦ'],
  [0xaa70, 0xaa70, 'Myanmar Khamti reduplication ꩰ'],
];

/** Letters with a compatibility decomposition that are still the letter their script writes. */
const COMPATIBILITY_LETTERS_KEPT = [
  [0x0587, 0x0587, 'Armenian ligature ech yiwn և (Գևորգ, Երևան)'],
  [0x0675, 0x0678, 'Arabic high hamza letters ٵ ٶ ٷ ٸ (Kazakh)'],
  [0x0e33, 0x0e33, 'Thai sara am ำ'],
  [0x0eb3, 0x0eb3, 'Lao vowel sign am ຳ'],
  [0x0edc, 0x0edd, 'Lao ho no ໜ, ho mo ໝ'],
];

/** Letters that read as hate symbols; no category or script rule can tell them from `山`. */
const DENIED_LETTERS = [
  [0x534d, 0x534d, 'left-facing swastika 卍'],
  [0x5350, 0x5350, 'right-facing swastika 卐'],
];

/** Marks made for decoration: the symbol marks, and the overlays / underlines of "fancy text". */
const DECORATIVE_MARKS = [
  [0x0305, 0x0305, 'combining overline'],
  [0x0332, 0x0333, 'combining low line, double low line'],
  [0x0334, 0x0338, 'combining overlays: tilde, strokes, solidi'],
  [0x033f, 0x033f, 'combining double overline'],
  [0x20d0, 0x20ff, 'combining marks for symbols (enclosing circle, keycap, …)'],
];

const APOSTROPHES = [0x0027, 0x2019, 0x02bb, 0x02bc];
const SEPARATORS = [0x002d, 0x2010, 0x2011, 0x00b7, 0x05be, 0x058a, 0x0f0b, 0x30a0, 0x30fb];
const PERIODS = [0x002e];
const JOINERS = [0x200c, 0x200d];

/** The classes, as `PersonName.bloom` numbers them. */
const CLASS = {
  LETTER: 1,
  MARK: 2,
  GENERIC_MARK: 3,
  SPACE: 4,
  APOSTROPHE: 5,
  SEPARATOR: 6,
  PERIOD: 7,
  JOINER: 8,
};

/** A property-escape class, lowered by regexpu-core to explicit ranges, as a `u`-mode probe. */
function probe(body) {
  const lowered = rewritePattern(`[${body}]`, 'u', { unicodePropertyEscapes: 'transform' });
  if (/\\[pP]\{/.test(lowered)) throw new Error(`regexpu-core left a property escape in ${body}`);
  return new RegExp(lowered, 'u');
}

const living = probe(LIVING_SCRIPTS.map((s) => `\\p{scx=${s}}`).join(''));
const joining = probe(JOINING_SCRIPTS.map((s) => `\\p{scx=${s}}`).join(''));
const letter = probe('\\p{L}');
const modifierLetter = probe('\\p{Lm}');
const mark = probe('\\p{Mn}\\p{Mc}');
const anyMark = probe('\\p{M}');
const inherited = probe('\\p{sc=Inherited}');
const space = probe('\\p{Zs}');
const ignorable = probe('\\p{Default_Ignorable_Code_Point}');

const inRanges = (ranges, cp) => ranges.some(([from, to]) => cp >= from && cp <= to);

/** Whether `ch` has a compatibility decomposition (NFKC differs from NFC). */
const isCompatibility = (ch) => ch.normalize('NFKC') !== ch.normalize('NFC');

for (const [from, to, why] of MODIFIER_LETTERS_KEPT) {
  for (let cp = from; cp <= to; cp++) {
    const ch = String.fromCodePoint(cp);
    if (!modifierLetter.test(ch) || !living.test(ch)) {
      throw new Error(
        `MODIFIER_LETTERS_KEPT U+${cp.toString(16)} (${why}) is not a living-script Lm`,
      );
    }
  }
}
for (const [from, to, why] of COMPATIBILITY_LETTERS_KEPT) {
  for (let cp = from; cp <= to; cp++) {
    const ch = String.fromCodePoint(cp);
    if (!letter.test(ch) || !living.test(ch) || !isCompatibility(ch)) {
      throw new Error(
        `COMPATIBILITY_LETTERS_KEPT U+${cp.toString(16)} (${why}) is not a compatibility letter`,
      );
    }
  }
}

/** Small capitals: Latin letters with no decomposition, so neither Lm nor NFKC catches them. */
const SMALL_CAPITALS = [
  [0x1d00, 0x1d2b, 'Phonetic Extensions small capitals and turned letters'],
  [0x0280, 0x0280, 'ʀ'],
  [0x0274, 0x0274, 'ɴ'],
  [0x0299, 0x0299, 'ʙ'],
  [0x029c, 0x029c, 'ʜ'],
  [0x029f, 0x029f, 'ʟ'],
  [0x0262, 0x0262, 'ɢ'],
  [0x026a, 0x026a, 'ɪ'],
  [0x028f, 0x028f, 'ʏ'],
  [0xa730, 0xa731, 'ꜰ ꜱ'],
  [0xa7af, 0xa7af, 'ꞯ'],
];

/** The class of one code point, 0 when a name never holds it. */
function classify(cp) {
  const ch = String.fromCodePoint(cp);
  if (APOSTROPHES.includes(cp)) return CLASS.APOSTROPHE;
  if (SEPARATORS.includes(cp)) return CLASS.SEPARATOR;
  if (PERIODS.includes(cp)) return CLASS.PERIOD;
  if (JOINERS.includes(cp)) return CLASS.JOINER;
  if (letter.test(ch)) {
    if (!living.test(ch) || ignorable.test(ch) || inRanges(DENIED_LETTERS, cp)) return 0;
    if (modifierLetter.test(ch) && !inRanges(MODIFIER_LETTERS_KEPT, cp)) return 0;
    if (isCompatibility(ch) && !inRanges(COMPATIBILITY_LETTERS_KEPT, cp)) return 0;
    if (inRanges(SMALL_CAPITALS, cp)) return 0;
    return CLASS.LETTER;
  }
  if (mark.test(ch)) {
    if (ignorable.test(ch) || inRanges(DECORATIVE_MARKS, cp)) return 0;
    return inherited.test(ch) ? CLASS.GENERIC_MARK : CLASS.MARK;
  }
  if (space.test(ch)) return cp === 0x1680 ? 0 : CLASS.SPACE;
  return 0;
}

/** Runs of equal value over the whole code space, as flat `[from, to, value, …]`. */
function runs(valueAt) {
  const out = [];
  let start = -1;
  let current = 0;
  for (let cp = 0; cp <= 0x110000; cp++) {
    const value = cp === 0x110000 || (cp >= 0xd800 && cp <= 0xdfff) ? 0 : valueAt(cp);
    if (value !== current) {
      if (current !== 0) out.push(start, cp - 1, current);
      start = cp;
      current = value;
    }
  }
  return out;
}

const classRuns = runs(classify);
const joiningRuns = runs((cp) => {
  const c = classify(cp);
  const ch = String.fromCodePoint(cp);
  return (c === CLASS.LETTER || c === CLASS.MARK || c === CLASS.GENERIC_MARK) && joining.test(ch)
    ? 1
    : 0;
});

/**
 * Code points a clean drops outright instead of spacing them out, so they never split a word:
 * the invisible ones (default-ignorable: format and bidi controls, variation selectors, fillers,
 * tags) and every combining mark the rule refuses (the overlays of `B̶e̶n̶`, the keycap of `1️⃣`).
 */
const droppedRuns = runs((cp) => {
  if (classify(cp) !== 0) return 0;
  const ch = String.fromCodePoint(cp);
  return ignorable.test(ch) || anyMark.test(ch) ? 1 : 0;
});

// Sanity: the tables must say what the rule says about the cases it was written for.
const assertClass = (cp, want, why) => {
  const got = classify(cp);
  if (got !== want)
    throw new Error(`U+${cp.toString(16)} (${why}): class ${got}, expected ${want}`);
};
assertClass(0x0041, CLASS.LETTER, 'A');
assertClass(0x5c71, CLASS.LETTER, '山');
assertClass(0x3005, CLASS.LETTER, '々');
assertClass(0x30fc, CLASS.LETTER, 'ー');
assertClass(0x0e33, CLASS.LETTER, 'ำ');
assertClass(0x0587, CLASS.LETTER, 'և');
assertClass(0x1d9c, 0, 'ᶜ modifier small c');
assertClass(0x02b8, 0, 'ʸ modifier small y');
assertClass(0x207f, 0, 'ⁿ superscript n');
assertClass(0x2071, 0, 'ⁱ superscript i');
assertClass(0x207c, 0, '⁼ superscript equals');
assertClass(0x1d400, 0, '𝐀 mathematical bold A');
assertClass(0xff21, 0, 'Ａ fullwidth A');
assertClass(0x1d00, 0, 'ᴀ small capital A');
assertClass(0x3164, 0, 'Hangul filler');
assertClass(0x5350, 0, '卐');
assertClass(0x23e9, 0, '⏩');
assertClass(0xfe0e, 0, 'VS15');
assertClass(0xfe0f, 0, 'VS16');
assertClass(0x0336, 0, 'long stroke overlay');
assertClass(0x0301, CLASS.GENERIC_MARK, 'combining acute');
assertClass(0x0e49, CLASS.MARK, 'Thai mai tho');
assertClass(0x200d, CLASS.JOINER, 'ZWJ');
assertClass(0x0030, 0, '0');
assertClass(0xaa04, 0, 'ꨄ Cham, decoration');
assertClass(0x1bc5, 0, 'ᯅ Batak, decoration');
assertClass(0x1c14, 0, 'ᰔ Lepcha, decoration');
assertClass(0xa565, 0, 'ꕥ Vai, decoration');

/** A flat Int table as decimal text, split into lines so no source line runs long. */
function table(values) {
  const lines = [];
  for (let i = 0; i < values.length; i += 24) lines.push(values.slice(i, i + 24).join(','));
  return lines.map((line, i) => `  "${line}${i < lines.length - 1 ? ',' : ''}"`).join(' +\n');
}

const source = `// GENERATED by scripts/generatePersonNameTables.mjs; do not edit. Regenerate with
// \`bun run generate:person-name\`, then \`bun run bloom\`.
//
// The character classes of a person's name (PersonName.bloom), resolved from Unicode properties
// by regexpu-core ${REGEXPU_VERSION} and Node's NFKC (Unicode ${process.versions.unicode}).
// Each table is flat decimal text, \`from,to,value\` per run of code points, sorted; a code point
// in no run has value 0. Text, not an [Int] literal, so no backend meets a huge array initialiser.

/// Every code point a person's name may hold, with its class (PERSON_NAME_LETTER …).
let PERSON_NAME_CLASS_RUNS_TEXT =
${table(classRuns)}

/// Letters and marks of the scripts that shape words with ZWNJ / ZWJ (value 1).
let PERSON_NAME_JOINING_RUNS_TEXT =
${table(joiningRuns)}

/// What a clean drops without leaving a space (value 1): invisible characters and refused marks.
let PERSON_NAME_DROPPED_RUNS_TEXT =
${table(droppedRuns)}
`;

writeFileSync(OUT_PATH, source);
const count = (r) => {
  let n = 0;
  for (let i = 0; i < r.length; i += 3) n += r[i + 1] - r[i] + 1;
  return n;
};
console.log(
  `Wrote ${OUT_PATH}: ${classRuns.length / 3} class runs (${count(classRuns)} code points), ` +
    `${joiningRuns.length / 3} joining runs, ${droppedRuns.length / 3} dropped runs; Unicode ${process.versions.unicode}`,
);
