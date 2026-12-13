/**
 * The short code a device sign-in shows for a person to type: `BCDF-2345`.
 *
 * A TV, a photo frame or a terminal starts a device sign-in
 * (`POST /auth/session/create`) and shows a QR plus a code. The request's
 * `authorizeCode` is 32 hex characters, which nobody types on a phone, so each
 * request also carries this `userCode` (the name RFC 8628 §6.1 gives it):
 * eight characters drawn at random by the server, shown as two groups of four.
 *
 * The alphabet has no vowels (no words can form) and none of `0 O 1 I`, which
 * read alike; `Y` is left out with the vowels. 28 symbols, eight of them:
 * 28^8 ≈ 3.8 × 10^11 codes, which the server pairs with a short expiry, a
 * per-client lookup rate and a lockout after repeated misses.
 *
 * Input is forgiving: case, spaces and hyphens are ignored, so `bcdf 2345`,
 * `bcdf2345` and `BCDF-2345` are the same code.
 *
 * This is the only implementation. The API imports it from `@oxy.so/contracts`;
 * clients from `@oxy.so/contracts/client`.
 */

/** Consonants and digits, with no vowels and none of `0 O 1 I`. */
export const DEVICE_USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';

/** Characters in a code, without its separator. */
export const DEVICE_USER_CODE_LENGTH = 8;

const GROUP_LENGTH = DEVICE_USER_CODE_LENGTH / 2;

/** Spaces, hyphens and the dashes a phone keyboard may substitute for one. */
const SEPARATORS = /[\s\-‐-―−]/g;

/**
 * The canonical form of a typed code (eight characters, upper case, no
 * separator), or `null` when it is not a code: a wrong length, or a character
 * outside the alphabet.
 */
export function normalizeDeviceUserCode(input: string): string | null {
  const code = input.replace(SEPARATORS, '').toUpperCase();
  if (code.length !== DEVICE_USER_CODE_LENGTH) return null;
  for (const char of code) {
    if (!DEVICE_USER_CODE_ALPHABET.includes(char)) return null;
  }
  return code;
}

/** Whether `input` is a user code once normalized. */
export function isDeviceUserCode(input: string): boolean {
  return normalizeDeviceUserCode(input) !== null;
}

/**
 * How a code is shown: `XXXX-XXXX`. Takes a canonical or a typed code; a value
 * that is not a code is returned as typed, never reshaped into one.
 */
export function formatDeviceUserCode(input: string): string {
  const code = normalizeDeviceUserCode(input);
  if (code === null) return input;
  return `${code.slice(0, GROUP_LENGTH)}-${code.slice(GROUP_LENGTH)}`;
}

/**
 * A code field's value as the person types: letters and digits upper-cased,
 * anything else dropped, at most eight of them, and the hyphen after the
 * fourth. A character outside the alphabet is kept (so the field never eats a
 * key silently) and makes the value fail {@link normalizeDeviceUserCode}.
 */
export function formatDeviceUserCodeInput(input: string): string {
  const typed = input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, DEVICE_USER_CODE_LENGTH);
  return typed.length > GROUP_LENGTH
    ? `${typed.slice(0, GROUP_LENGTH)}-${typed.slice(GROUP_LENGTH)}`
    : typed;
}
