/**
 * `oxy.appProfiles` — the account holder's per-application profiles
 * (OxyHQ/oxy#2602).
 *
 * Oxy stores the default public display name, avatar, bio and links. An
 * application the registry gives a profile surface may hold an override of one
 * or more of those four fields; the legal name and the username are never
 * per application. This namespace is the owner's lane (Accounts → Profiles):
 * `list` returns every application that has a surface and nothing else,
 * `update` writes one application's override, `reset` returns it to the Oxy
 * defaults.
 *
 * Optimistic concurrency: every profile carries a `version` (`0` while the
 * account has no override there). Send it back as `ifMatch`; when it is no
 * longer current the API answers 409 `APP_PROFILE_VERSION_CONFLICT`, which
 * rejects as an `OxyApiError` that {@link isAppProfileVersionConflict}
 * recognises. Reload with `list`, then retry.
 *
 * Wire types live in `@oxy.so/contracts` (`appProfiles.ts`).
 */
import type { AppProfilePatch, OwnerAppProfile, OwnerAppProfileList } from '@oxy.so/contracts';
import { APP_PROFILE_ERROR_CODES } from '@oxy.so/contracts/client';
import type { OxyContext } from '../client/context';
import { OxyApiError } from '../OxyServices.errors';

const OWNER_ROUTE = '/users/me/app-profiles';

/** Options of {@link AppProfilesApi.update}. */
export interface AppProfileUpdateOptions {
  /**
   * The `version` the edit was based on. The write is refused with a version
   * conflict when the profile changed since. `0` means "no override yet".
   */
  ifMatch?: number;
}

/** Whether `error` is the API refusing a write because the profile's version moved on. */
export function isAppProfileVersionConflict(error: unknown): boolean {
  return (
    error instanceof OxyApiError &&
    error.status === 409 &&
    error.code === APP_PROFILE_ERROR_CODES.versionConflict
  );
}

/** Whether `error` is the API refusing a write that names a field the application does not support. */
export function isAppProfileFieldNotSupported(error: unknown): boolean {
  return (
    error instanceof OxyApiError &&
    error.status === 400 &&
    error.code === APP_PROFILE_ERROR_CODES.fieldNotSupported
  );
}

export class AppProfilesApi {
  constructor(protected readonly ctx: OxyContext) {}

  /**
   * The current user's profile in every application that has a profile surface
   * (and only those). Never cached: it is the editing view.
   */
  async list(): Promise<OwnerAppProfile[]> {
    const res = await this.ctx.request<OwnerAppProfileList>('GET', OWNER_ROUTE, undefined, {
      cache: false,
    });
    return res.profiles;
  }

  /**
   * Change one application's override, or the account holder's
   * `linkToOtherProfiles` choice for it. Per field, `{ source: 'oxy' }` returns
   * the field to the Oxy default and `{ source: 'app', value }` sets the override.
   * Resolves with the updated profile (its new `version` included).
   *
   * 404 `APP_PROFILE_NOT_FOUND` for an application without a surface; 400
   * `FIELD_NOT_SUPPORTED_FOR_APP` ({@link isAppProfileFieldNotSupported}) for a
   * field the application does not support; 409 on a stale `ifMatch`
   * ({@link isAppProfileVersionConflict}).
   */
  async update(
    appId: string,
    patch: AppProfilePatch,
    options: AppProfileUpdateOptions = {},
  ): Promise<OwnerAppProfile> {
    return this.ctx.request<OwnerAppProfile>(
      'PATCH',
      `${OWNER_ROUTE}/${encodeURIComponent(appId)}`,
      patch,
      {
        cache: false,
        retry: false,
        ...(options.ifMatch !== undefined
          ? { headers: { 'If-Match': String(options.ifMatch) } }
          : {}),
      },
    );
  }

  /** Return every field of one application's profile to the Oxy default (deletes the override). */
  async reset(appId: string): Promise<OwnerAppProfile> {
    return this.ctx.request<OwnerAppProfile>(
      'DELETE',
      `${OWNER_ROUTE}/${encodeURIComponent(appId)}`,
      undefined,
      { cache: false, retry: false },
    );
  }
}
