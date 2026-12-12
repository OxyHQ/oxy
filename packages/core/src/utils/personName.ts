/**
 * A person's name, by the one rule every Oxy surface shares (owner, 2026-12-12): a person's
 * name is a real name. It holds letters of any living script, the marks those scripts put on a
 * letter, spaces, the hyphen, the apostrophe (' ’) and the period, and nothing else: no emoji,
 * digits, symbols, other punctuation, invisible characters, superscripts, modifier letters,
 * small capitals or "fancy font" letters. `Jean-Luc`, `O'Brien`, `J. R. R. Tolkien`,
 * `佐々木 健太`, `محمد‌رضا`, `ශ්‍රී` pass; `⏩︎VOTE⏪︎`, `ᶜʸⁿⁱᶜⁱˢᵐ`, `𝓑𝓮𝓷`, `B̶e̶n̶` and `Ben 🐧` do not.
 *
 * The rule itself lives in core's Bloom module (`lib/OxyCore/PersonName.bloom`, compiled into
 * `src/bloom`) so the account screens of `@oxy.so/services`, which are Bloom, run the very same
 * code. It works on code points against generated tables (`PersonNameTables.bloom`), with no
 * Unicode property escape, so it also runs on Hermes.
 *
 * Two modes over that one rule:
 *  - {@link isValidDisplayName} (validate): a native name is refused when it breaks the rule.
 *  - {@link cleanDisplayName} (sanitize): a name synced from another network (or stored before
 *    the rule) is made to follow it — compatibility letters become plain ones (NFKC:
 *    `ᶜʸⁿⁱᶜⁱˢᵐ` → `cynicism`, `𝓑𝓮𝓷` → `Ben`, `Ｂｅｎ` → `Ben`), emoji, symbols and digits go,
 *    the placement rules repair what is left, spaces collapse and the length is capped. Its
 *    output always passes {@link isValidDisplayName}.
 */

import {
  isValidPersonName,
  personNameClass,
  personNameCodePoints,
  personNameDrops,
  personNameRepaired,
} from '../bloom/Sources/OxyCore/PersonName';
import { normalizeInlineText } from './textNormalization';

/** Maximum stored length of a person's name, in UTF-16 code units after cleaning. */
export const MAX_DISPLAY_NAME_LENGTH = 80;

/**
 * Whether `raw` already is a person's name by the rule (checked on its NFC form, so a
 * decomposed accent is the same name as a composed one). An empty or all-space name is valid:
 * it clears the name; call sites that need one, and the length, check that apart.
 */
export function isValidDisplayName(raw: string): boolean {
  return isValidPersonName(raw.normalize('NFC'));
}

/** How much of an untrusted name is read at all: well past what a cleaned name can keep. */
const MAX_RAW_NAME_LENGTH = 1024;

/** A `:shortcode:` custom emoji of a fediverse server (`:bongoCat:`), which draws nothing here. */
const SHORTCODE_PATTERN = /:[A-Za-z0-9_+-]+:/g;

/** Marks people type for an apostrophe: ‘ ʹ ʾ ʿ ` ´ ′ ՚ — each becomes ’. */
const APOSTROPHE_LIKE = new Set([0x2018, 0x02b9, 0x02be, 0x02bf, 0x0060, 0x00b4, 0x2032, 0x055a]);

/** Dashes people type for a hyphen: ‒ – — ― − — each becomes `-` (kept only between letters). */
const DASH_LIKE = new Set([0x2012, 0x2013, 0x2014, 0x2015, 0x2212]);

/**
 * Compatibility characters whose plain form reads as a word, not as the name: ™ ℠ ℡ № ℻ ℹ,
 * the squared and circled CJK units and ideographs (㎏ ㊙ 🈁). Never mapped; dropped.
 */
const NEVER_MAPPED_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x2116, 0x2116],
  [0x2120, 0x2122],
  [0x2139, 0x2139],
  [0x213b, 0x213b],
  [0x3200, 0x33ff],
  [0x1f200, 0x1f2ff],
];

/**
 * Small capitals (`ᴀʙᴄ`), the one "fancy font" with no decomposition for NFKC to undo: each
 * becomes its lowercase letter.
 */
const SMALL_CAPITALS: ReadonlyMap<number, string> = new Map([
  [0x1d00, 'a'],
  [0x0299, 'b'],
  [0x1d04, 'c'],
  [0x1d05, 'd'],
  [0x1d07, 'e'],
  [0xa730, 'f'],
  [0x0262, 'g'],
  [0x029c, 'h'],
  [0x026a, 'i'],
  [0x1d0a, 'j'],
  [0x1d0b, 'k'],
  [0x029f, 'l'],
  [0x1d0d, 'm'],
  [0x0274, 'n'],
  [0x1d0f, 'o'],
  [0x1d18, 'p'],
  [0x0280, 'r'],
  [0xa731, 's'],
  [0x1d1b, 't'],
  [0x1d1c, 'u'],
  [0x1d20, 'v'],
  [0x1d21, 'w'],
  [0x028f, 'y'],
  [0x1d22, 'z'],
]);

function inRanges(ranges: ReadonlyArray<readonly [number, number]>, codePoint: number): boolean {
  return ranges.some(([from, to]) => codePoint >= from && codePoint <= to);
}

/** Every code point of `text` is one a name holds (any class but 0). */
function holdsOnlyNameCharacters(text: string): boolean {
  return personNameCodePoints(text).every((codePoint) => personNameClass(codePoint) !== 0);
}

/**
 * The plain form of a character a name never holds, or `undefined` to drop it: a fancy-font,
 * superscript, modifier, fullwidth, halfwidth or circled letter becomes its plain letter(s)
 * (NFKC), the negative circled and squared capitals (🅐 🅰, which have no decomposition) their
 * capital, a small capital its lowercase letter, an apostrophe-like mark ’ and a dash `-`.
 */
function plainForm(codePoint: number): string | undefined {
  if (APOSTROPHE_LIKE.has(codePoint)) return '’';
  if (DASH_LIKE.has(codePoint)) return '-';
  const smallCapital = SMALL_CAPITALS.get(codePoint);
  if (smallCapital) return smallCapital;
  if (codePoint >= 0x1f150 && codePoint <= 0x1f169) {
    return String.fromCharCode(0x41 + codePoint - 0x1f150);
  }
  if (codePoint >= 0x1f170 && codePoint <= 0x1f189) {
    return String.fromCharCode(0x41 + codePoint - 0x1f170);
  }
  if (inRanges(NEVER_MAPPED_RANGES, codePoint)) return undefined;
  const character = String.fromCodePoint(codePoint);
  const plain = character.normalize('NFKC');
  if (plain === character || plain.trim() === '') return undefined;
  return holdsOnlyNameCharacters(plain) ? plain : undefined;
}

/** `text` with every character a name never holds mapped to its plain form, dropped or spaced. */
function mapToNameCharacters(text: string): string {
  let out = '';
  for (const codePoint of personNameCodePoints(text)) {
    if (personNameClass(codePoint) !== 0) {
      out += String.fromCodePoint(codePoint);
      continue;
    }
    if (personNameDrops(codePoint)) continue;
    out += plainForm(codePoint) ?? ' ';
  }
  return out;
}

/** The placement rules, then the whitespace collapse and the length cap, until nothing moves. */
function placed(text: string): string {
  let current = text;
  for (let pass = 0; pass < 4; pass++) {
    const repaired = String.fromCodePoint(...personNameRepaired(personNameCodePoints(current)));
    let next = normalizeInlineText(repaired);
    if (next.length > MAX_DISPLAY_NAME_LENGTH) {
      // Never cut a surrogate pair in half.
      let end = MAX_DISPLAY_NAME_LENGTH;
      const last = next.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
      next = next.slice(0, end).trim();
    }
    if (next === current) return next;
    current = next;
  }
  return current;
}

/**
 * Clean an untrusted person's name (a synced account's, or one stored before the rule) into one
 * that passes {@link isValidDisplayName}:
 *
 *  1. NFC, and `:shortcode:` emoji removed (before the colons go, so the word goes with them).
 *  2. Every character a name never holds becomes its plain form when it has one
 *     (`ᶜʸⁿⁱᶜⁱˢᵐ` → `cynicism`, `𝓑𝓮𝓷` → `Ben`, `ｱｲ` → `アイ`, ‘ → ’, – → -), is dropped when
 *     it is invisible (variation selectors, zero-width space, bidi controls) or a refused
 *     combining mark (the overlays of `B̶e̶n̶`), and becomes a
 *     space otherwise (emoji, symbols, digits, brackets, other punctuation).
 *  3. NFC again (a mapped letter may compose with the accent after it), then the placement
 *     rules: a hyphen or separator only between letters, a period only after one, an
 *     apostrophe touching a letter, a mark only on a letter (never the same one twice, at most
 *     six, three of them generic), a joiner only inside a word. Spaces collapse, the ends trim,
 *     and the name is capped at {@link MAX_DISPLAY_NAME_LENGTH}.
 *
 * `⏩︎VOTE⏪︎ ᶜʸⁿⁱᶜⁱˢᵐ⁼ᵃᶜᶜᵉᵖᵗᵃⁿᶜᵉ (Ben Royce)` → `VOTE cynicism acceptance Ben Royce`. An empty
 * result means nothing real was left: the caller stores no name, and every app shows the handle.
 */
export function cleanDisplayName(raw: string): string {
  // A remote name can be any length; nothing past this can survive the cap anyway.
  const bounded = String(raw).slice(0, MAX_RAW_NAME_LENGTH);
  const mapped = mapToNameCharacters(bounded.normalize('NFC').replace(SHORTCODE_PATTERN, ' '));
  return placed(mapped.normalize('NFC'));
}
