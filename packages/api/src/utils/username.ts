/**
 * Username CANONICALIZATION — what a submitted handle becomes before it is
 * judged.
 *
 * This file no longer decides what is legal. That is one rule, in one place:
 * `usernameSchema` in `@oxy.so/contracts`, imported by every write path here and
 * by every client. This module answers the other question — what string the
 * policy is applied TO — and the two are deliberately separate:
 * canonicalization is about the same name written two ways, policy is about
 * which names exist.
 *
 * The predecessor of this file declared its own pattern and listed two of the
 * three others it knew about; there were six.
 * `packages/contracts/src/__tests__/usernamePolicySingleSource.test.ts` is what
 * now makes a seventh impossible to add quietly.
 */

import { SIGN_IN_ERROR_CODES, USERNAME_LOWERCASE_MESSAGE } from '@oxy.so/contracts';
import { normalizeInlineText } from '@oxy.so/core';
import { BadRequestError } from './error';

/**
 * The 400 for a username with a capital letter, on every write path (ADR 0074).
 *
 * Usernames are lowercase and a capital is REFUSED, never folded: `Alice` is not turned
 * into `alice` behind the person's back. `code` is `USERNAME_NOT_LOWERCASE` so a client
 * tells it from any other refused username without reading the English sentence.
 */
export class UsernameNotLowercaseError extends BadRequestError {
  override readonly code: string = SIGN_IN_ERROR_CODES.usernameNotLowercase;

  constructor(
    message: string = USERNAME_LOWERCASE_MESSAGE,
    details: Record<string, unknown> = { field: 'username' },
  ) {
    super(message, details);
    this.name = 'UsernameNotLowercaseError';
  }
}

/**
 * The error a refused username becomes: the one for a capital letter, and a plain 400
 * naming the `username` field for every other rule `usernameSchema` reports.
 */
export function usernameRefusal(message: string): BadRequestError {
  return message === USERNAME_LOWERCASE_MESSAGE
    ? new UsernameNotLowercaseError()
    : new BadRequestError(message, { field: 'username' });
}

/**
 * Canonicalize a submitted username before it is validated, compared, or stored.
 *
 * Uses the canonical single-line normalizer: NFC + whitespace collapse + trim.
 * Interior whitespace is NOT silently removed — it collapses to a space, which
 * `usernameSchema` then rejects. Silently squashing `"al ice"` into `"alice"`
 * would hand the user an account under a name they never chose.
 *
 * NFC is the part `usernameSchema` cannot do for itself: a decomposed sequence
 * and its precomposed form are the same name to a reader, and only one of them
 * should ever reach the unique index.
 */
export function normalizeUsername(raw: string): string {
  return normalizeInlineText(raw);
}

/**
 * Refuse a username that carries a capital, for the writers that do not run
 * `usernameSchema` (an agent or automated profile named by a connector, a federated
 * handle the registry already lower-cased). The backstop is the database's
 * `users_username_lowercase_check`; this answers with the 400 that names the rule
 * instead of letting the write fail as a 500.
 */
export function assertLowercaseUsername(username: string): void {
  if (username !== username.toLowerCase()) throw new UsernameNotLowercaseError();
}
