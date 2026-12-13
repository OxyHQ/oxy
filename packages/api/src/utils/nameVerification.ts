import { ApiError } from './error';

/**
 * Why a first/last name edit was refused: the error's `code`, which a client maps
 * to its own copy.
 *
 * `users.name_verified_at` is set when an account's name was verified; until a
 * re-verification clears it, `name.first` / `name.last` are fixed (OxyHQ/oxy#2602).
 * The public `name.displayName` is NOT locked. There is no verification flow yet.
 */
export const NAME_VERIFICATION_REFUSALS = {
  locked: 'NAME_VERIFIED_LOCKED',
} as const;

/** An instant as ISO 8601 from a `Date` or an already-serialized ISO string; else `null`. */
export function isoInstantOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The stored column's view of a name part: a blank value is NULL. */
function blankToNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Refuse a change to `name.first` / `name.last` on an account whose name is
 * verified (`nameVerifiedAt` set).
 *
 * A part counts as changed only when its normalized value differs from the stored
 * one AND so does the raw value: a client that PUTs the whole profile back echoes
 * the stored text, and a stored value that predates today's normalization must not
 * make an unrelated edit fail (the same write-not-read asymmetry as the username
 * check). A part the write does not name is untouched, and `displayName` is never
 * inspected.
 */
export function assertVerifiedNameUnchanged(
  nameVerifiedAt: unknown,
  stored: { first?: string | null; last?: string | null } | undefined,
  raw: unknown,
  normalized: unknown,
): void {
  if (isoInstantOrNull(nameVerifiedAt) === null || !isRecord(normalized)) return;
  const rawName = isRecord(raw) ? raw : {};
  for (const part of ['first', 'last'] as const) {
    if (!(part in normalized)) continue;
    const current = stored?.[part] ?? null;
    if (blankToNull(normalized[part]) === current) continue;
    if (blankToNull(rawName[part]) === current) continue;
    throw new ApiError(
      400,
      'A verified name cannot be changed until it is verified again',
      NAME_VERIFICATION_REFUSALS.locked,
      { field: `name.${part}` },
    );
  }
}
