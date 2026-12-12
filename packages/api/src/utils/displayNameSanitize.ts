/**
 * Account-name cleaning for untrusted input: the strip-side twin of
 * `@oxy.so/core`'s `isValidAccountName`. {@link cleanAccountName} picks the
 * policy from the account's `kind` (`ACCOUNT_NAME_POLICY_BY_KIND` in
 * `@oxy.so/contracts`): a person's name goes through core's `cleanDisplayName`
 * (the person-name rule in sanitize mode: compatibility letters made plain,
 * emoji, symbols, digits and invisible characters removed, the placement of
 * hyphens, periods and apostrophes repaired), a title through
 * {@link cleanAccountTitle}.
 *
 * The person-name rule is NOT restated here: it is core's (`personName.ts`, over
 * OxyCore's `PersonName.bloom`), the same code the API's 400 and the account
 * screens run, so the clean and the gate can never drift. Its output holds no
 * `<`, `>`, `&` or `"`, so a cleaned name carries no markup.
 */

import {
  ACCOUNT_TITLE_DISALLOWED_SOURCE,
  ACCOUNT_TITLE_MAX_LENGTH,
  accountNamePolicyForKind,
  type AccountKind,
} from '@oxy.so/contracts';
import { cleanDisplayName, normalizeInlineText } from '@oxy.so/core';

/** Matches a `:shortcode:` emoji token (e.g. `:bongoCat:`, `:+1:`). */
const SHORTCODE_PATTERN = /:[A-Za-z0-9_+-]+:/g;

/** Every character the title policy disallows, compiled from the contract's source. */
const TITLE_DISALLOWED_PATTERN = new RegExp(ACCOUNT_TITLE_DISALLOWED_SOURCE, 'gu');

/** Cap `value` at `max` code units, trimming again in case the cut landed on a space. */
function capped(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max).trim();
}

/**
 * Produce a clean title from arbitrary input: `:shortcode:` tokens (a remote
 * server's custom emoji, which render as nothing here) and every character the
 * title policy disallows become spaces, then the canonical single-line
 * normalizer collapses whitespace, and the result is capped. Digits and
 * punctuation are kept — they belong to titles. The output always satisfies
 * `isValidAccountName(output, kind)` for every non-personal kind, and holds no
 * `<` or `>`, so it carries no markup.
 */
export function cleanAccountTitle(raw: string): string {
  const collapsed = normalizeInlineText(
    String(raw)
      .normalize('NFC')
      .replace(SHORTCODE_PATTERN, ' ')
      .replace(TITLE_DISALLOWED_PATTERN, ' '),
  );
  return capped(collapsed, ACCOUNT_TITLE_MAX_LENGTH);
}

/** Clean an untrusted name for an account of `kind`, by that kind's policy. */
export function cleanAccountName(raw: string, kind: AccountKind | null | undefined): string {
  return accountNamePolicyForKind(kind) === 'person'
    ? cleanDisplayName(raw)
    : cleanAccountTitle(raw);
}

/**
 * The `users` name columns for ONE untrusted name string — what a federated
 * source or an automated account supplies — cleaned by `kind` and stored in the
 * shape that kind has on every path:
 *
 *  - a person's name in `nameFirst` (the column people search and the
 *    `first`/`last` readers see) and `nameDisplay`;
 *  - a title in `nameDisplay` alone, exactly where a native organization,
 *    project, bot or channel keeps it — a title is nobody's given name.
 *
 * `nameLast` is always cleared: one string never carries a family name.
 */
export function untrustedNameColumns(
  raw: string | null | undefined,
  kind: AccountKind | null | undefined,
): { nameFirst: string | null; nameLast: null; nameDisplay: string | null } {
  const name = cleanAccountName(raw ?? '', kind) || null;
  return {
    nameFirst: accountNamePolicyForKind(kind) === 'person' ? name : null,
    nameLast: null,
    nameDisplay: name,
  };
}
