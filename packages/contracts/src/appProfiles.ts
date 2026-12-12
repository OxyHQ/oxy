/**
 * Per-application profiles — wire contract (OxyHQ/oxy#2602).
 *
 * Three audiences, one vocabulary:
 *
 * - the ACCOUNT HOLDER (Accounts → Profiles): `GET/PATCH/DELETE /users/me/app-profiles[/:appId]`,
 *   which sees every application's profile and is the only reader that does;
 * - an APPLICATION (Mention, Allo): `GET/PATCH /app-profiles/self/users/:userId`, which
 *   sees and edits ITS OWN profile only — the application is the verified credential's,
 *   never a request value;
 * - a visitor: nothing here. The public profile endpoint answers with the values the
 *   calling application shows and carries no `source`, no application list.
 *
 * PRIVACY: no schema in this file is returned by a public endpoint, and the
 * application-facing ones never name another application.
 */

import { z } from 'zod';
import {
  APP_PROFILE_ACCOUNT_TYPES,
  APP_PROFILE_BIO_MAX_LENGTH,
  APP_PROFILE_DISPLAY_NAME_MAX_LENGTH,
  APP_PROFILE_FIELD_SOURCES,
  APP_PROFILE_FIELDS,
  APP_PROFILE_LINK_TITLE_MAX_LENGTH,
  APP_PROFILE_LINK_URL_MAX_LENGTH,
} from './client/appProfiles';
import { PROFILE_LINKS_MAX } from './client/userResponse';
import { utf16MaxLength, utf16MinLength } from './stringChecks';

export {
  APP_PROFILE_ACCOUNT_TYPES,
  appProfileAccountType,
  APP_PROFILE_BIO_MAX_LENGTH,
  APP_PROFILE_DISPLAY_NAME_MAX_LENGTH,
  APP_PROFILE_ERROR_CODES,
  APP_PROFILE_FIELD_SOURCES,
  APP_PROFILE_FIELDS,
  APP_PROFILE_LINK_TITLE_MAX_LENGTH,
  APP_PROFILE_LINK_URL_MAX_LENGTH,
} from './client/appProfiles';
export type {
  AppProfileAccountType,
  AppProfileErrorCode,
  AppProfileField,
  AppProfileFieldSource,
  AppProfileLink,
} from './client/appProfiles';

export const appProfileFieldSchema = z.enum(APP_PROFILE_FIELDS);
export const appProfileFieldSourceSchema = z.enum(APP_PROFILE_FIELD_SOURCES);

export const appProfileLinkSchema = z.strictObject({
  url: z
    .string()
    .trim()
    .check(utf16MinLength(1))
    .check(utf16MaxLength(APP_PROFILE_LINK_URL_MAX_LENGTH)),
  title: z.string().check(utf16MaxLength(APP_PROFILE_LINK_TITLE_MAX_LENGTH)).optional(),
});

/**
 * One field of a write: `{ source: 'oxy' }` returns the field to the Oxy default
 * (any `value` is refused: there is nothing to keep); `{ source: 'app', value }`
 * sets the override. `source: 'app'` with a blank value is stored and shows the Oxy
 * default (an empty override never blanks a profile).
 */
function fieldPatch<Value extends z.ZodType>(value: Value) {
  return z.discriminatedUnion('source', [
    z.strictObject({ source: z.literal('oxy') }),
    z.strictObject({ source: z.literal('app'), value: value.nullable() }),
  ]);
}

export const appProfileDisplayNamePatchSchema = fieldPatch(
  z.string().check(utf16MaxLength(APP_PROFILE_DISPLAY_NAME_MAX_LENGTH)),
);
/** The value is a file id of the account holder's own file. */
export const appProfileAvatarPatchSchema = fieldPatch(
  z.string().check(utf16MinLength(1)).check(utf16MaxLength(128)),
);
export const appProfileBioPatchSchema = fieldPatch(
  z.string().check(utf16MaxLength(APP_PROFILE_BIO_MAX_LENGTH * 10)),
);
export const appProfileLinksPatchSchema = fieldPatch(
  z.array(appProfileLinkSchema).max(PROFILE_LINKS_MAX),
);

/**
 * The write body, shared by the owner route and the application route. At least one
 * key is required, and an unknown key is refused (`strict`), never ignored: a client
 * that misspells a field must hear about it.
 *
 * `linkToOtherProfiles` is the account holder's own privacy opt-in and is refused on
 * the application route (an application cannot consent for the person).
 */
export const appProfilePatchSchema = z
  .strictObject({
    displayName: appProfileDisplayNamePatchSchema.optional(),
    avatar: appProfileAvatarPatchSchema.optional(),
    bio: appProfileBioPatchSchema.optional(),
    links: appProfileLinksPatchSchema.optional(),
    linkToOtherProfiles: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Name at least one field to change');

export type AppProfilePatch = z.infer<typeof appProfilePatchSchema>;

/** A profile's values, by field. `null` is "nothing to show" (no avatar, no bio). */
export const appProfileValuesSchema = z.strictObject({
  displayName: z.string().nullable(),
  avatar: z.string().nullable(),
  bio: z.string().nullable(),
  links: z.array(appProfileLinkSchema.extend({ title: z.string() })),
});

export type AppProfileValues = z.infer<typeof appProfileValuesSchema>;

export const appProfileSourcesSchema = z.strictObject({
  displayName: appProfileFieldSourceSchema,
  avatar: appProfileFieldSourceSchema,
  bio: appProfileFieldSourceSchema,
  links: appProfileFieldSourceSchema,
});

export type AppProfileSources = z.infer<typeof appProfileSourcesSchema>;

export const appProfileSupportSchema = z.strictObject({
  displayName: z.boolean(),
  avatar: z.boolean(),
  bio: z.boolean(),
  links: z.boolean(),
  bioMaxLength: z.number().int().positive(),
  linksMax: z.number().int().positive(),
});

export type AppProfileSupport = z.infer<typeof appProfileSupportSchema>;

/**
 * `GET /app-profiles/self/users/:userId` and the body of a successful `PATCH` there:
 * the profile THIS application shows for the account. Fields the application does
 * not support are the Oxy default and `source: 'oxy'`; `version` is the override's
 * version (`0` when the account has none) and keys the application's cache.
 */
export const resolvedAppProfileSchema = z.strictObject({
  userId: z.string().min(1),
  /** `person` or `organization`: for JSON-LD `Person` vs `Organization`. */
  accountType: z.enum(APP_PROFILE_ACCOUNT_TYPES),
  profile: appProfileValuesSchema,
  source: appProfileSourcesSchema,
  supports: appProfileSupportSchema,
  version: z.number().int().nonnegative(),
});

export type ResolvedAppProfile = z.infer<typeof resolvedAppProfileSchema>;

/** One application as the account holder sees it in Accounts → Profiles. */
export const ownerAppProfileSchema = z.strictObject({
  appId: z.string().min(1),
  name: z.string(),
  icon: z.string().nullable(),
  supports: appProfileSupportSchema,
  /** The Oxy default the application falls back to. */
  defaults: appProfileValuesSchema,
  /** The stored override, by field (`null` where none is stored). */
  override: appProfileValuesSchema,
  /** The stored source by field. */
  source: appProfileSourcesSchema,
  /** What the application actually shows. */
  effective: appProfileValuesSchema,
  linkToOtherProfiles: z.boolean(),
  /** `0` when the account has no override here; send it back as `If-Match`. */
  version: z.number().int().nonnegative(),
});

export type OwnerAppProfile = z.infer<typeof ownerAppProfileSchema>;

export const ownerAppProfileListSchema = z.strictObject({
  profiles: z.array(ownerAppProfileSchema),
});

export type OwnerAppProfileList = z.infer<typeof ownerAppProfileListSchema>;
