import type { AccountKind } from './accountGraph';

/**
 * Per-application profiles — the Zod-free half (OxyHQ/oxy#2602).
 *
 * Oxy owns identity: the username, the legal name and the DEFAULT public display
 * name, avatar, bio and links. An application the registry gives a profile surface
 * (`app_profile_surfaces`) may hold an override of ONE OR MORE of four fields;
 * everything else (the legal name, the username) is never per application.
 *
 * The schemas live in `../appProfiles`; this file carries the vocabulary clients
 * and servers share without pulling Zod into a client bundle.
 */

/** The fields an application may override. The legal name is not one of them. */
export const APP_PROFILE_FIELDS = ['displayName', 'avatar', 'bio', 'links'] as const;

export type AppProfileField = (typeof APP_PROFILE_FIELDS)[number];

/** Where a field's shown value comes from: the Oxy default, or the application's override. */
export const APP_PROFILE_FIELD_SOURCES = ['oxy', 'app'] as const;

export type AppProfileFieldSource = (typeof APP_PROFILE_FIELD_SOURCES)[number];

/** Longest bio an application shows unless its surface sets another bound. */
export const APP_PROFILE_BIO_MAX_LENGTH = 500;

/** Longest per-application display name, in UTF-16 code units. */
export const APP_PROFILE_DISPLAY_NAME_MAX_LENGTH = 80;

/** Longest link URL and title, in UTF-16 code units. */
export const APP_PROFILE_LINK_URL_MAX_LENGTH = 2048;
export const APP_PROFILE_LINK_TITLE_MAX_LENGTH = 40;

/**
 * What an account IS, for a public page that has to say so (JSON-LD `Person` vs
 * `Organization`): a person, or an organization. Derived from the account `kind`
 * ({@link appProfileAccountType}); it is the one account-type signal the resolved
 * profile adds and carries nothing private.
 */
export const APP_PROFILE_ACCOUNT_TYPES = ['person', 'organization'] as const;

export type AppProfileAccountType = (typeof APP_PROFILE_ACCOUNT_TYPES)[number];

/**
 * `personal` and `bot` accounts are a `person` (a bot is a character, not an
 * institution); every non-personal grouping — organization, project, community,
 * channel — is an `organization`.
 */
export function appProfileAccountType(kind: AccountKind): AppProfileAccountType {
  return kind === 'personal' || kind === 'bot' ? 'person' : 'organization';
}

/** Stable machine codes the profile routes answer with (`code` in the error body). */
export const APP_PROFILE_ERROR_CODES = {
  /** The write names a field the application's registry surface does not support. */
  fieldNotSupported: 'FIELD_NOT_SUPPORTED_FOR_APP',
  /** `If-Match` named a version that is no longer current. */
  versionConflict: 'APP_PROFILE_VERSION_CONFLICT',
  /** The token holds no scope for a field the write names. */
  insufficientScope: 'APP_PROFILE_SCOPE_REQUIRED',
  /** The application has no profile surface, or the account is not one it can read. Never says which. */
  notFound: 'APP_PROFILE_NOT_FOUND',
} as const;

export type AppProfileErrorCode =
  (typeof APP_PROFILE_ERROR_CODES)[keyof typeof APP_PROFILE_ERROR_CODES];

/** One profile link as a client sends and reads it. */
export interface AppProfileLink {
  url: string;
  /** The owner's own title; empty when the link has none. */
  title?: string;
}
