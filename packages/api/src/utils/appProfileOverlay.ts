/**
 * Lay an application's profile override over a public profile DTO (OxyHQ/oxy#2602).
 *
 * `GET /profiles/username/:username` answers an application with the profile THAT
 * application shows: when its override applies to a field, the override replaces the
 * Oxy default in the field the existing response already carries it in. Nothing is
 * added to the response: no `source`, no application list, no new key. The legal
 * name (`name.first`, `name.last`, `name.full`) is never touched; only the public
 * `name.displayName` is.
 *
 * Pure: the caller decides WHICH application (a verified credential's, never a request
 * value) and loads its override through `profileResolution.service.ts`.
 */

import type { appProfileOverrides } from '../services/profileResolution.service';

/** The override values that apply (`appProfileOverrides`). */
export type AppliedProfileOverrides = ReturnType<typeof appProfileOverrides>;

/** The part of a public profile DTO an override can replace. */
export interface OverlayTarget {
  name?: object;
  avatar?: string | null;
  bio?: string | null;
  description?: string | null;
  links?: string[];
  linksMetadata?: unknown[];
}

/** True when `applied` replaces at least one field. */
export function hasAppliedOverrides(applied: AppliedProfileOverrides): boolean {
  return (
    applied.displayName !== undefined ||
    applied.avatar !== undefined ||
    applied.bio !== undefined ||
    applied.links !== undefined
  );
}

/**
 * The profile with the applied overrides laid over it. With none applied, the SAME
 * object is returned, so a caller with no override gets the response it always got.
 *
 * - `displayName` -> `name.displayName`
 * - `avatar` -> `avatar`
 * - `bio` -> `bio` and its deprecated mirror `description`
 * - `links` -> `linksMetadata` (`{ url, title, description: '' }`) and the `links` URL list
 */
export function overlayAppProfile<T extends OverlayTarget>(
  response: T,
  applied: AppliedProfileOverrides,
): T {
  if (!hasAppliedOverrides(applied)) return response;
  const patch: OverlayTarget = {};
  if (applied.displayName !== undefined)
    patch.name = { ...response.name, displayName: applied.displayName };
  if (applied.avatar !== undefined) patch.avatar = applied.avatar;
  if (applied.bio !== undefined) {
    patch.bio = applied.bio;
    patch.description = applied.bio;
  }
  if (applied.links !== undefined) {
    patch.links = applied.links.map((link) => link.url);
    patch.linksMetadata = applied.links.map((link) => ({
      url: link.url,
      title: link.title,
      description: '',
    }));
  }
  return Object.assign({}, response, patch);
}
