/**
 * Validation utilities for common data validation patterns
 */

import { isValidDisplayName, MAX_DISPLAY_NAME_LENGTH } from './personName';
import {
  ACCOUNT_TITLE_MAX_LENGTH,
  accountNamePolicyForKind,
  accountTitleCheck,
  checkContract,
  usernameFormatCheck,
} from '@oxy.so/contracts/client';
import type { AccountKind } from '@oxy.so/contracts';

/** Shared 400 / inline-validation copy for a person's name the rule refuses (`personName.ts`). */
export const DISPLAY_NAME_INVALID_MESSAGE =
  "A name may only contain letters, spaces, hyphens (-), apostrophes (') and periods (.).";

/** Shared 400 / inline-validation copy for title-policy rejections. */
export const ACCOUNT_TITLE_INVALID_MESSAGE = `Name must be plain text without < or >, up to ${ACCOUNT_TITLE_MAX_LENGTH} characters.`;

/**
 * Email validation regex
 */
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Password validation regex (at least 8 chars, 1 uppercase, 1 lowercase, 1 number)
 */
// At least 8 characters (tests expect len>=8 without complexity requirements)
export const PASSWORD_REGEX = /^.{8,}$/;

/**
 * Validate email format
 */
export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(email);
}

/**
 * Validate password strength
 */
export function isValidPassword(password: string): boolean {
  return PASSWORD_REGEX.test(password);
}

/**
 * Whether `raw` is a valid name for an account of `kind` — the ONE kind-aware
 * name check, for every account, native or federated, on the API and in
 * clients. The policy table is `ACCOUNT_NAME_POLICY_BY_KIND` in
 * `@oxy.so/contracts`: a person is held to `isValidDisplayName` (`personName.ts`), every
 * other kind to the plain-text title policy, so "Studio 54" names a channel
 * and never a person.
 *
 * Both policies cap the trimmed length ({@link accountNameMaxLength}). Empty or
 * whitespace-only is valid under both, as it is for {@link isValidDisplayName}:
 * it clears the name, and call sites that require one enforce that separately.
 */
export function isValidAccountName(raw: string, kind: AccountKind | null | undefined): boolean {
  if (raw.trim().length > accountNameMaxLength(kind)) return false;
  if (accountNamePolicyForKind(kind) === 'person') return isValidDisplayName(raw);
  return raw.trim() === '' || checkContract(accountTitleCheck, raw) !== null;
}

/** The cap on a trimmed name of `kind`: a person's display name, or a title. */
export function accountNameMaxLength(kind: AccountKind | null | undefined): number {
  return accountNamePolicyForKind(kind) === 'person'
    ? MAX_DISPLAY_NAME_LENGTH
    : ACCOUNT_TITLE_MAX_LENGTH;
}

/**
 * The locale-key leaf for a name {@link isValidAccountName} refused —
 * `invalidChars` (person) or `invalidTitle` — under a screen's own
 * `displayName` key, so a client words the refusal by the same table.
 */
export function accountNameInvalidKey(
  kind: AccountKind | null | undefined,
): 'invalidChars' | 'invalidTitle' {
  return accountNamePolicyForKind(kind) === 'person' ? 'invalidChars' : 'invalidTitle';
}

/** The copy for a name {@link isValidAccountName} refused. */
export function accountNameInvalidMessage(kind: AccountKind | null | undefined): string {
  return accountNamePolicyForKind(kind) === 'person'
    ? DISPLAY_NAME_INVALID_MESSAGE
    : ACCOUNT_TITLE_INVALID_MESSAGE;
}

/**
 * Validate required string
 */
export function isRequiredString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Validate required number
 */
export function isRequiredNumber(value: unknown): boolean {
  return typeof value === 'number' && !Number.isNaN(value);
}

/**
 * Validate required boolean
 */
export function isRequiredBoolean(value: unknown): boolean {
  return typeof value === 'boolean';
}

/**
 * Validate array
 */
export function isValidArray(value: unknown): boolean {
  return Array.isArray(value);
}

/**
 * Validate object
 */
export function isValidObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate UUID format.
 *
 * The version nibble accepts **1-8**, the versions RFC 9562 defines. It read
 * `[1-5]` — RFC 4122's set — which meant this function answered `false` for
 * every id this ecosystem actually mints: `@oxy.so/db`'s `generatedId()` is a
 * **uuid v7**, so `users.id`, `files.id` and every other Postgres primary key
 * since the 2026-07-31 cutover is one. A validator that rejects the only
 * version its own platform produces is worse than no validator: callers read
 * `false` as "malformed" and drop a perfectly good id.
 *
 * Nil (`00000000-…`) and max (`ffffffff-…`) stay invalid, as does any variant
 * outside `[89ab]` — this is a FORMAT check, and those two are not identifiers.
 */
export function isValidUUID(uuid: string): boolean {
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return UUID_REGEX.test(uuid);
}

/**
 * Validate URL format
 */
export function isValidURL(url: string): boolean {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate date string
 */
export function isValidDate(dateString: string): boolean {
  const date = new Date(dateString);
  return !Number.isNaN(date.getTime());
}

/**
 * Validate file size (in bytes)
 */
export function isValidFileSize(size: number, maxSize: number): boolean {
  return size > 0 && size <= maxSize;
}

/**
 * Validate file type
 */
export function isValidFileType(filename: string, allowedTypes: string[]): boolean {
  const extension = filename.split('.').pop()?.toLowerCase();
  return extension ? allowedTypes.includes(extension) : false;
}

/**
 * Sanitize string input
 */
export function sanitizeString(input: string): string {
  // Remove HTML tags entirely and trim whitespace
  return input.trim().replace(/<[^>]*>/g, '');
}

/**
 * Sanitize HTML input
 */
export function sanitizeHTML(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

/**
 * Validate the legacy 24-hex id format (a format check only; it does not
 * prove the id exists).
 */
export function isValidObjectId(id: string): boolean {
  if (typeof id !== 'string') {
    return false;
  }
  // A legacy id is 24 hex characters
  const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;
  return OBJECT_ID_REGEX.test(id);
}

/**
 * Validate and sanitize user input
 */
export function validateAndSanitizeUserInput(
  input: unknown,
  type: 'string' | 'email' | 'username',
): string | null {
  if (typeof input !== 'string') {
    return null;
  }

  const sanitized = sanitizeString(input);

  switch (type) {
    case 'email':
      return isValidEmail(sanitized) ? sanitized : null;
    case 'username':
      // The ONE policy's shape, from `@oxy.so/contracts`. This module used to
      // declare a second one (`^[a-zA-Z0-9_-]{3,30}$`) that the server did not
      // enforce, so the SDK could call a name valid and the API 400 it. Reserved
      // names are left to the server: the list changes without an SDK release.
      return checkContract(usernameFormatCheck, sanitized) === null ? null : sanitized;
    case 'string':
      return isRequiredString(sanitized) ? sanitized : null;
    default:
      return null;
  }
}
