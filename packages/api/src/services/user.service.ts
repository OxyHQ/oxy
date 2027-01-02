import { saveColorPalettes } from './colorPalettes.service';
import { externalIdentities, externalIdentityActors } from '../db/schema/externalIdentities';
import { USERS_BY_IDS_INCLUDES, type UsersByIdsInclude } from '../schemas/users.schemas';
/**
 * User Service
 *
 * Business logic layer for user-related operations.
 * Separates route handlers from business logic for better testability and maintainability.
 *
 * ## Storage rules
 *
 * - **There are no stored follow arrays or counters.** `user_follows` is the
 *   single authority and every total is a `count(*)` over it. The wire carries
 *   `_count: { followers, following }` as a MEASUREMENT, so it cannot drift from
 *   the edges and follow/unfollow has no counter maintenance to get wrong.
 * - **No follow-type filter.** `user_follows` holds user edges only; see
 *   `db/schema/userFollows.ts`.
 * - **No id-shape guards.** A `text` id that names no user simply matches no
 *   rows, so a malformed id takes the "no such user" path.
 */

import { and, asc, eq, inArray, ne, notInArray, or, sql, type SQL } from '@oxy.so/db/drizzle';
import { publicColumns } from '@oxy.so/db/assert';
import { getDb, type Database, type DatabaseOrTransaction } from '../config/postgres';
import { blocks } from '../db/schema/blocks';
import { PROTECTED_COLUMNS_BY_TABLE } from '../db/schema/protectedColumns';
import { ethosBalances } from '../db/schema/ethosBalances';
import { restrictions } from '../db/schema/restrictions';
import { userAncestors } from '../db/schema/userAncestors';
import { userFollows } from '../db/schema/userFollows';
import { userLinkMetadata } from '../db/schema/userLinkMetadata';
import {
  buildProfileLinkRows,
  hydrateProfileLinks,
  parseProfileLinkInputs,
} from './profileLinks.service';
import { type USER_LOCATION_TYPES, userLocations } from '../db/schema/userLocations';
import {
  type ACCOUNT_KINDS,
  type ACCOUNT_STATUSES,
  type USER_TYPES,
  users,
} from '../db/schema/users';
import { userVerifiedDomains } from '../db/schema/userVerifiedDomains';
import { logger } from '../utils/logger';
import userCache from '../utils/userCache';
import {
  getEquivalentUserIds,
  getEquivalentUserGroups,
  expandEquivalentUserIds,
  resolveCanonicalUserId,
  resolveExternalIdentityUsers,
  resolveExternalIdentityUsersInGroups,
  equivalentGroupMembers,
} from './externalIdentityRegistry.service';
import securityActivityService from './securityActivityService';
import {
  followAccounts,
  removeAccountRelationships,
  unfollowAccounts,
} from './followCommand.service';
import type { FollowEventCause } from '../db/schema/followEvents';
import { sanitizeProfileUpdate } from '../utils/sanitize';
import {
  resolveProfileMediaApplicationId,
  syncProfileAvatarReference,
} from './profileMediaReferences.service';
import {
  normalizeLinksMetadata,
  normalizeLocations,
  normalizeProfileName,
} from '../utils/profileTextNormalization';
import { normalizeUsername, usernameRefusal } from '../utils/username';
import { ApiError, BadRequestError, ConflictError, NotFoundError } from '../utils/error';
import { assertVerifiedNameUnchanged, isoInstantOrNull } from '../utils/nameVerification';
import { accountService } from './account.service';
import type { Request } from 'express';
import type {
  PaginatedResponse,
  PublicUserProfile,
  ProfileUpdateInput,
  UserStatistics,
  FollowActionResult,
  ViewerGraph,
  FollowGraphParams,
} from '../types/user.types';
import {
  publicUserColumns,
  publicUserColumnsWithoutLinks,
  publicUserFollowCounts,
  toPublicUserView,
  type LinkMetadataDto,
  type PublicUserRow,
  type PublicUserView,
} from '../utils/publicUserProjection';
import {
  assertColorNotReserved,
  normalizeUserColor,
  isAssignableUserColor,
  isUserColorPreset,
} from '../utils/profileColor';
import {
  userIdentityFields,
  deriveIsFederated,
  primaryLocationOf,
  toThemePreference,
} from '../utils/userTransform';
import {
  accountNameInvalidKey,
  accountNameInvalidMessage,
  isValidAccountName,
  normalizeLocale,
} from '@oxy.so/core';
import { buildUserDid } from './did.service';
import {
  DATE_OF_BIRTH_REFUSALS,
  ageBandOf,
  dateOfBirthSchema,
  isSelfServiceBandChange,
  type AgeBand,
  isAccountKind,
  usernameSchemaForAccountKind,
  type UserRelationship,
  PROFILE_LINKS_MAX,
  PRONOUNS,
} from '@oxy.so/contracts';
import { deriveTrustScore, trustLevelSchema, trustScoreSchema } from '@oxy.so/contracts';
import type { NameParts } from '../utils/displayName';

// Constants
import { PAGINATION } from '../utils/constants';
import {
  MAX_FOLLOWING_FOR_MUTUALS,
  MAX_MUTUAL_IDS,
  MAX_FOLLOWS_OF_FOLLOWS_IDS,
  MAX_FOF_FIRST_HOP,
  MAX_FOLLOWING_IDS,
  MAX_BLOCKED_IDS,
} from '../utils/recommendationWeights';
import graphCache from '../utils/graphCache';
import blockCache, { restrictCache } from '../utils/blockCache';
import {
  discoverableUserPredicate,
  visibleOrganizationIdentityPredicate,
} from '../utils/profileQuery';

/** The most moderators a community's public roster lists. */
const MAX_COMMUNITY_MODERATORS = 100;

/**
 * A profile as its OWNER sees it — the public view plus the fields
 * `formatUserResponse` emits only under `includePrivateFields`.
 */
export interface SelfUserView extends PublicUserView {
  userPreferences?: { displayCurrency?: 'USD' | 'EUR' | 'FAIR' };
  languages: string[];
  phone?: string;
  address?: string;
  birthday?: string;
  /** The structured date of birth. See `users.dateOfBirth`'s own comment. */
  dateOfBirth?: string;
  themePreference?: { mode: 'light' | 'dark' | 'system'; colorPreset: string };
  /**
   * When the first and last name were verified (ISO 8601), or `null` while they
   * are editable. Owner-only: it never rides a public view.
   */
  nameVerifiedAt: string | null;
  /** The places saved on the profile, in the order they were saved. Owner-only. */
  locations: SavedLocation[];
}

/**
 * The minimal surface {@link UserService.formatUserResponse} reads.
 *
 * Every property is `unknown` so ANY caller shape is structurally assignable
 * with no cast — the same technique `UserIdentitySource` already uses in
 * `utils/userTransform.ts`, and the reason this serializer needs no knowledge of
 * which query produced its input. The producers in this package are
 * {@link PublicUserView} and {@link SelfUserView}.
 */
export interface UserResponseSource {
  languages?: unknown;
  /** The account's pronouns, from the closed list. */
  pronouns?: unknown;
  _id?: unknown;
  /** Present on objects whose identifier was already folded into `id`. */
  id?: unknown;
  username?: unknown;
  name?: unknown;
  avatar?: unknown;
  publicKey?: unknown;
  verified?: unknown;
  bio?: unknown;
  description?: unknown;
  color?: unknown;
  links?: unknown;
  linksMetadata?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  /** Standing, emitted publicly — see the note at its assignment in the serializer. */
  ethosTier?: unknown;
  trustLevel?: unknown;
  trustScore?: unknown;
  phone?: unknown;
  address?: unknown;
  birthday?: unknown;
  dateOfBirth?: unknown;
  themePreference?: unknown;
  userPreferences?: unknown;
  type?: unknown;
  /** Account-graph classification (`personal` / `organization` / `channel` …). */
  kind?: unknown;
  federation?: unknown;
  privacySettings?: unknown;

  // ---- flat Drizzle columns, accepted for the SAME reason `userIdentityFields`
  // accepts `nameFirst`/`nameLast` (`utils/userTransform.ts`): this function
  // takes a structurally-permissive input, so a caller that hands it a raw
  // `users` row does not fail tsc — it would silently emit no `federation` and
  // an unconditional `fediverseSharing: true`. Both are wire contract. Accepting
  // both shapes in the one serializer beats each ported batch reassembling the
  // object and drifting.
  nameFirst?: unknown;
  nameLast?: unknown;
  nameDisplay?: unknown;
  /** Owner-only: a `Date` (flat row) or ISO string (self view). */
  nameVerifiedAt?: unknown;
  /** Owner-only: the saved places ({@link SelfUserView}). */
  locations?: unknown;
  federationActorUri?: unknown;
  federationDomain?: unknown;
  privacyFediverseSharing?: unknown;
  privacyIsPrivateAccount?: unknown;
  themePreferenceMode?: unknown;
  themePreferenceColorPreset?: unknown;
}

/** Which side of a follow edge names the counterparty being listed. */
type FollowUserEdgeField = 'followerId' | 'followedId';

/**
 * Paginate follow edges whose counterparty user is not archived or in the
 * punitive `restricted` ethos tier. Counts and pages on visible users
 * only so `total` / `hasMore` stay accurate after tombstoned/restricted
 * accounts are filtered out of discovery lists.
 *
 * The eligibility half is an ordinary inner join, and the SORT precedes
 * OFFSET/LIMIT so it orders the full match set rather than the page.
 */
async function paginateActiveFollowUserIds(
  db: Database,
  edgePredicate: SQL,
  userIdField: FollowUserEdgeField,
  limit: number,
  offset: number,
): Promise<{ userIds: string[]; total: number }> {
  const counterparty = userFollows[userIdField];
  const where = and(edgePredicate, discoverableUserPredicate());

  const [countRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(userFollows)
    .innerJoin(users, eq(users.id, counterparty))
    .where(where);

  const total = countRow?.total ?? 0;
  if (total === 0) {
    return { userIds: [], total: 0 };
  }

  const pageRows = await db
    .select({ userId: counterparty })
    .from(userFollows)
    .innerJoin(users, eq(users.id, counterparty))
    .where(where)
    // Hash account identity, never the edge timestamp/id: re-following must
    // not move a person to either end. The identity tiebreak handles hash
    // collisions; the edge id only disambiguates equivalent-account edges.
    .orderBy(sql`md5(${counterparty})`, counterparty, userFollows.id)
    .offset(offset)
    .limit(limit);

  return { total, userIds: pageRows.map((row) => row.userId) };
}

/** Drop archived/restricted ids while preserving the caller's ordering. */
async function filterDiscoverableUserIds(db: Database, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) {
    return [];
  }

  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, userIds), discoverableUserPredicate()));

  const eligible = new Set(rows.map((row) => row.id));
  return userIds.filter((id) => eligible.has(id));
}

/** Load a page of public rows and return them in the id order supplied. */
async function loadPublicUsersInOrder(
  db: Database,
  orderedIds: string[],
): Promise<PublicUserView[]> {
  if (orderedIds.length === 0) return [];

  const rows = await db.select(publicUserColumns).from(users).where(inArray(users.id, orderedIds));

  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered: PublicUserView[] = [];
  for (const id of orderedIds) {
    const row = byId.get(id);
    if (row) ordered.push(await toPublicUserView(row));
  }
  return ordered;
}

/**
 * Per-target outcome of a bulk follow operation.
 * - `success: true, alreadyFollowing: false`  → newly followed
 * - `success: true, alreadyFollowing: true`   → already followed (no-op / raced)
 * - `success: false, alreadyFollowing: false` → non-existent user, or self
 */
export interface BulkFollowEntry {
  userId: string;
  success: boolean;
  alreadyFollowing: boolean;
}

/**
 * Result contract for `bulkFollow`. `followedCount` counts ONLY follows that
 * were newly created by this call (excludes already-following and raced
 * duplicate inserts).
 */
export interface BulkFollowResult {
  results: BulkFollowEntry[];
  followedCount: number;
}

/**
 * Per-target outcome of a bulk unfollow operation.
 * - `success: true, wasFollowing: true`   → was followed and has been removed
 * - `success: true, wasFollowing: false`  → valid id that wasn't followed
 *   (desired end state already holds — not following)
 * - `success: false, wasFollowing: false` → the caller's own id
 */
export interface BulkUnfollowEntry {
  userId: string;
  success: boolean;
  wasFollowing: boolean;
}

/**
 * Result contract for `bulkUnfollow`. `unfollowedCount` counts ONLY follows that
 * were actually removed by this call.
 */
export interface BulkUnfollowResult {
  results: BulkUnfollowEntry[];
  unfollowedCount: number;
}

/** Follower/following totals for the two sides of a follow edge. */
export interface FollowCounts {
  followers: number;
  following: number;
}

/**
 * Result of the `followUser` primitive. `created` is `true` only when THIS call
 * inserted the edge; a repeated call on an already-existing edge is an
 * idempotent no-op that reports `created: false`.
 */
export interface FollowUserResult {
  created: boolean;
  counts: FollowCounts;
}

/**
 * Result of the `unfollowUser` primitive. `removed` is `true` only when THIS
 * call deleted the edge; unfollowing an edge that does not exist is an
 * idempotent no-op that reports `removed: false`.
 */
export interface UnfollowUserResult {
  removed: boolean;
  counts: FollowCounts;
}

/**
 * Normalize a profile `color` value with the SAME canonicalization the write
 * below applies. `normalizeUserColor` is shared with the account graph, which
 * writes this column too, so the two paths cannot canonicalize differently and
 * disagree about what the reserved-color gate is looking at. Non-string values
 * are passed through untouched for the caller's own handling.
 */
function normalizeProfileColor(value: unknown): unknown {
  return typeof value === 'string' ? normalizeUserColor(value) : value;
}

/**
 * Canonicalize ONE profile-update field into exactly the form that will be
 * persisted. Every field whose value carries human- or third-party-authored text
 * is normalized here, at the single write chokepoint, so no caller can store a
 * value that a client would then render with `white-space: pre-wrap` intact.
 *
 * `bio` / `description` / `address` and the other free-text fields are already
 * normalized upstream by `sanitizeProfileUpdate` (which delegates to the
 * canonical multiline normalizer); the fields listed here are the ones it
 * deliberately skips because they are structured, not plain strings.
 *
 * Fields with no text of their own (avatar id, birthday, preference objects,
 * …) pass through untouched.
 */
function normalizeProfileField(
  key: string,
  value: unknown,
  kind: (typeof ACCOUNT_KINDS)[number] | undefined,
): unknown {
  switch (key) {
    case 'color':
      return normalizeProfileColor(value);
    case 'name':
      return normalizeProfileName(value, kind);
    case 'username':
      return typeof value === 'string' ? normalizeUsername(value) : value;
    case 'linksMetadata':
      return normalizeLinksMetadata(value);
    case 'locations':
      return normalizeLocations(value);
    default:
      return value;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The `federation` subdocument rebuilt from a FLAT `users` row, or `undefined`
 * when the row carries no federation data — a local account, which is what
 * `formatUserResponse` tests for.
 */
function flatFederation(source: {
  federationActorUri?: unknown;
  federationDomain?: unknown;
}): { actorUri?: string; domain?: string } | undefined {
  const actorUri = stringOrUndefined(source.federationActorUri);
  const domain = stringOrUndefined(source.federationDomain);
  return actorUri || domain ? { actorUri, domain } : undefined;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * An absent optional string may arrive as `''`; the schema stores NULL. Both
 * mean "not set", and a write of either must land as NULL so the two states
 * cannot coexist.
 */
function blankToNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value;
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Whether the account holder is an adult: the `adult` age band (ADR 0067).
 *
 * `isAdult` predates the bands and stays for the apps that read it; both come
 * from the one derivation in `@oxy.so/contracts` (`ageBandOf`, UTC "today",
 * never stored), so they cannot disagree. Not configurable per app: the point
 * of a platform signal is that every app answers the question the same way.
 */
function computeIsAdult(dateOfBirth: string): boolean {
  return ageBandOf(dateOfBirth) === 'adult';
}

/**
 * Every column of `users` a self-view reads — the public set plus the four
 * owner-only fields. `phone` is named EXPLICITLY: it is a protected column
 * (`db/schema/protectedColumns.ts`), so naming it is how a caller opts in, and
 * that opt-in is greppable exactly because there is no helper for it.
 */
const selfUserColumns = {
  ...publicUserColumns,
  preferenceDisplayCurrency: users.preferenceDisplayCurrency,
  languages: users.languages,
  phone: users.phone,
  address: users.address,
  birthday: users.birthday,
  dateOfBirth: users.dateOfBirth,
  nameVerifiedAt: users.nameVerifiedAt,
  themePreferenceMode: users.themePreferenceMode,
  themePreferenceColorPreset: users.themePreferenceColorPreset,
} as const;

type SelfUserRow = PublicUserRow & {
  preferenceDisplayCurrency: 'USD' | 'EUR' | 'FAIR' | null;
  languages: string[];
  phone: string | null;
  address: string | null;
  birthday: string | null;
  dateOfBirth: string | null;
  nameVerifiedAt: Date | null;
  themePreferenceMode: 'light' | 'dark' | 'system' | null;
  themePreferenceColorPreset: string | null;
};

/** One saved place, as the owner reads it and writes it back. */
export type SavedLocation = Awaited<ReturnType<typeof readSavedLocations>>[number];

/**
 * The places an account saved on its profile, in the order it saved them. A save
 * replaces the whole list at one instant, so the row ids, which ascend as the
 * rows are written, order the places within it.
 */
async function readSavedLocations(userId: string) {
  const rows = await getDb()
    .select()
    .from(userLocations)
    .where(eq(userLocations.userId, userId))
    .orderBy(asc(userLocations.createdAt), asc(userLocations.id));
  return rows.map((location) => ({
    id: location.locationKey,
    name: location.name,
    label: location.label ?? undefined,
    type: location.type,
    address: {
      street: location.street ?? undefined,
      streetNumber: location.streetNumber ?? undefined,
      streetDetails: location.streetDetails ?? undefined,
      postalCode: location.postalCode ?? undefined,
      city: location.city ?? undefined,
      state: location.state ?? undefined,
      country: location.country ?? undefined,
      formattedAddress: location.formattedAddress ?? undefined,
    },
    coordinates:
      location.latitude !== null && location.longitude !== null
        ? { lat: location.latitude, lon: location.longitude }
        : undefined,
    metadata: {
      placeId: location.placeId ?? undefined,
      osmId: location.osmId ?? undefined,
      osmType: location.osmType ?? undefined,
      countryCode: location.countryCode ?? undefined,
      timezone: location.timezone ?? undefined,
    },
    createdAt: location.createdAt,
    updatedAt: location.updatedAt,
  }));
}

/**
 * Flat self row → the owner-facing view.
 *
 * The theme preference is emitted only when BOTH halves are present, which the
 * `users_theme_preference_check` constraint already makes the only
 * representable state — the check here keeps the DTO honest regardless.
 */
async function toSelfUserView(row: SelfUserRow): Promise<SelfUserView> {
  const [publicView, locations] = await Promise.all([
    toPublicUserView(row),
    readSavedLocations(row.id),
  ]);
  const view: SelfUserView = {
    ...publicView,
    locations,
    userPreferences: { displayCurrency: row.preferenceDisplayCurrency ?? undefined },
    languages: row.languages,
    phone: row.phone ?? undefined,
    address: row.address ?? undefined,
    birthday: row.birthday ?? undefined,
    dateOfBirth: row.dateOfBirth ?? undefined,
    nameVerifiedAt: row.nameVerifiedAt?.toISOString() ?? null,
  };
  if (row.themePreferenceMode !== null && row.themePreferenceColorPreset !== null) {
    view.themePreference = {
      mode: row.themePreferenceMode,
      colorPreset: row.themePreferenceColorPreset,
    };
  }
  return view;
}

/**
 * The privacy settings, wire key → column.
 *
 * The wire nests these as ONE `privacySettings` object. They are 22 flat
 * `boolean` columns (`db/schema/users.ts` explains why a 1:1 child table would have
 * bought a join on every profile read for nothing), which makes this map the
 * single place the wire's nesting is unwound — read and write both go through
 * it, so a key can never be readable and unwritable, or vice versa.
 */
const PRIVACY_SETTING_COLUMNS = {
  isPrivateAccount: users.privacyIsPrivateAccount,
  hideOnlineStatus: users.privacyHideOnlineStatus,
  hideLastSeen: users.privacyHideLastSeen,
  profileVisibility: users.privacyProfileVisibility,
  loginAlerts: users.privacyLoginAlerts,
  blockScreenshots: users.privacyBlockScreenshots,
  login: users.privacyLogin,
  biometricLogin: users.privacyBiometricLogin,
  showActivity: users.privacyShowActivity,
  allowTagging: users.privacyAllowTagging,
  allowMentions: users.privacyAllowMentions,
  hideReadReceipts: users.privacyHideReadReceipts,
  allowDirectMessages: users.privacyAllowDirectMessages,
  dataSharing: users.privacyDataSharing,
  locationSharing: users.privacyLocationSharing,
  analyticsSharing: users.privacyAnalyticsSharing,
  sensitiveContent: users.privacySensitiveContent,
  autoFilter: users.privacyAutoFilter,
  muteKeywords: users.privacyMuteKeywords,
  discoverableByEmail: users.privacyDiscoverableByEmail,
  discoverableByPhone: users.privacyDiscoverableByPhone,
  fediverseSharing: users.privacyFediverseSharing,
} as const;

/** A privacy toggle's wire name. */
export type PrivacySettingKey = keyof typeof PRIVACY_SETTING_COLUMNS;

/** The full privacy-settings object, exactly as the two endpoints return it. */
export type PrivacySettingsResponse = Record<PrivacySettingKey, boolean>;

/** The TS property name of the `users` column each toggle is stored in. */
const PRIVACY_SETTING_PROPERTIES: Record<PrivacySettingKey, string> = {
  isPrivateAccount: 'privacyIsPrivateAccount',
  hideOnlineStatus: 'privacyHideOnlineStatus',
  hideLastSeen: 'privacyHideLastSeen',
  profileVisibility: 'privacyProfileVisibility',
  loginAlerts: 'privacyLoginAlerts',
  blockScreenshots: 'privacyBlockScreenshots',
  login: 'privacyLogin',
  biometricLogin: 'privacyBiometricLogin',
  showActivity: 'privacyShowActivity',
  allowTagging: 'privacyAllowTagging',
  allowMentions: 'privacyAllowMentions',
  hideReadReceipts: 'privacyHideReadReceipts',
  allowDirectMessages: 'privacyAllowDirectMessages',
  dataSharing: 'privacyDataSharing',
  locationSharing: 'privacyLocationSharing',
  analyticsSharing: 'privacyAnalyticsSharing',
  sensitiveContent: 'privacySensitiveContent',
  autoFilter: 'privacyAutoFilter',
  muteKeywords: 'privacyMuteKeywords',
  discoverableByEmail: 'privacyDiscoverableByEmail',
  discoverableByPhone: 'privacyDiscoverableByPhone',
  fediverseSharing: 'privacyFediverseSharing',
};

/**
 * The whole account, nested in its document shape.
 *
 * `PUT /users/resolve` (the federation upsert) returns the raw document rather
 * than a DTO, and `req.user` is built from it; both are read by code that uses
 * the document's OWN key names. The
 * schema is flat (`name_first`, `federation_domain`, `privacy_*`, …) and the
 * embedded arrays are child tables, so this is where both are put back.
 *
 * `_id` is present ALONGSIDE `id`, which is the documented contract
 * (`@oxy.so/contracts` `resolveUserId` = `user.id ?? user._id`): these responses
 * never went through the model's `toJSON`, so they carried both. `id` reproduces
 * the model's `id` virtual (`publicKey ?? _id`) and `did` its `did` virtual.
 */
export interface AccountDocument {
  /**
   * The ACCOUNT ID (`users.id`) — unconditionally, on this document and on
   * `req.user`. Distinct from {@link AccountDocument.id} below, which is the
   * model's old `id` virtual and is the PUBLIC KEY whenever the account has
   * one. `middleware/auth.ts` documents why the authenticated call sites read
   * this one.
   */
  _id: string;
  /** The old `id` virtual: `publicKey ?? _id`. NOT reliably the account id. */
  id: string;
  did: string;

  /**
   * The fields below are the ones the REQUEST PATH reads off `req.user`, and
   * they are declared rather than left to the index signature for a specific
   * reason: `middleware/auth.ts` used to attach this value through an
   * `as IUser & Document` cast, so `tsc` checked none of these reads. Removing
   * the cast without declaring them would have turned each into an `unknown`
   * error at the call site; declaring them is what makes the reads CHECKED
   * instead — the values were always these types, only the type was missing.
   *
   * Everything else stays behind the index signature: this document carries the
   * whole account, and enumerating all of it here would be a second copy of the
   * schema that drifts.
   */
  username?: string;
  email?: string;
  publicKey?: string;
  avatar?: string;
  name: { first?: string; last?: string; displayName?: string };
  kind: (typeof ACCOUNT_KINDS)[number];
  type: (typeof USER_TYPES)[number];
  accountStatus: (typeof ACCOUNT_STATUSES)[number];
  isStaff: boolean;
  verified: boolean;
  federation: { actorUri?: string; domain?: string };
  privacySettings: PrivacySettingsResponse;
  createdAt: Date;
  updatedAt: Date;

  [key: string]: unknown;
}

/**
 * Every `users` column a self-document read may carry — the whole table minus
 * the protected set (`db/schema/protectedColumns.ts`).
 */
const accountDocumentColumns = publicColumns(users, PROTECTED_COLUMNS_BY_TABLE);

export class UserService {
  /**
   * The account's full privacy settings, or null when no such account exists.
   *
   * Every key is always present: the columns are `NOT NULL` with defaults.
   */
  async readPrivacySettings(userId: string): Promise<PrivacySettingsResponse | null> {
    const [row] = await getDb()
      .select(PRIVACY_SETTING_COLUMNS)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row ?? null;
  }

  /**
   * Merge a PARTIAL privacy-settings patch and return the whole updated object.
   *
   * Only the keys the caller supplied are written — a whole-object replace
   * would wipe every toggle the client did not send.
   *
   * @returns The updated settings, or null when no such account exists.
   */
  async updatePrivacySettings(
    userId: string,
    settings: Partial<PrivacySettingsResponse>,
  ): Promise<PrivacySettingsResponse | null> {
    const columnUpdates: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(settings)) {
      if (typeof value !== 'boolean') continue;
      const property = PRIVACY_SETTING_PROPERTIES[key as PrivacySettingKey];
      if (property) columnUpdates[property] = value;
    }

    if (Object.keys(columnUpdates).length > 0) {
      const [updated] = await getDb()
        .update(users)
        .set(columnUpdates)
        .where(eq(users.id, userId))
        .returning(PRIVACY_SETTING_COLUMNS);
      if (!updated) return null;
      // Bust the in-memory user cache so the next `getUserBySession` serves the
      // fresh settings instead of the stale snapshot. Without this the client
      // refetch on mutation success silently reverts the toggle.
      userCache.invalidate(userId);
      return updated;
    }

    return this.readPrivacySettings(userId);
  }

  /**
   * The whole account as a document — see {@link AccountDocument}.
   *
   * Six queries because six tables hold the document; they run in parallel and this is a single-account read, so the fan-out is
   * constant, not per-row.
   */
  async readAccountDocument(userId: string): Promise<AccountDocument | null> {
    userId = await resolveCanonicalUserId(userId);
    const db = getDb();

    const [rows, ancestorRows, locations, linkRows, domainRows, balanceRows] = await Promise.all([
      db.select(accountDocumentColumns).from(users).where(eq(users.id, userId)).limit(1),
      db
        .select({ ancestorId: userAncestors.ancestorId })
        .from(userAncestors)
        .where(eq(userAncestors.userId, userId))
        .orderBy(userAncestors.depth),
      readSavedLocations(userId),
      db
        .select()
        .from(userLinkMetadata)
        .where(eq(userLinkMetadata.userId, userId))
        .orderBy(userLinkMetadata.position),
      db
        .select({
          domain: userVerifiedDomains.domain,
          verifiedAt: userVerifiedDomains.verifiedAt,
          method: userVerifiedDomains.method,
        })
        .from(userVerifiedDomains)
        .where(eq(userVerifiedDomains.userId, userId)),
      db
        .select({ total: ethosBalances.total })
        .from(ethosBalances)
        .where(eq(ethosBalances.userId, userId))
        .limit(1),
    ]);

    const row = rows[0];
    if (!row) return null;
    const linksMetadata = await hydrateProfileLinks(linkRows);

    return {
      _id: row.id,
      // The model's `id` virtual: the public key when the account has one,
      // otherwise the account id.
      id: row.publicKey ?? row.id,
      did: buildUserDid(row.id),
      username: row.username ?? undefined,
      email: row.email ?? undefined,
      publicKey: row.publicKey ?? undefined,
      name: {
        first: row.nameFirst ?? undefined,
        last: row.nameLast ?? undefined,
        displayName: row.nameDisplay ?? undefined,
      },
      kind: row.kind,
      // Ordered, primary first — never reordered on the way out.
      accountCategories: row.accountCategories,
      parentAccountId: row.parentAccountId ?? undefined,
      rootAccountId: row.rootAccountId ?? undefined,
      ancestors: ancestorRows.map((ancestor) => ancestor.ancestorId),
      accountStatus: row.accountStatus,
      type: row.type,
      federation: flatFederation(row) ?? {},
      automation: row.automationOwnerId ? { ownerId: row.automationOwnerId } : {},
      verified: row.verified,
      ethosRankWeight: row.ethosRankWeight,
      ethosTier: row.ethosTier,
      // Deprecated: the former names of the two fields above.
      reputationRankWeight: row.ethosRankWeight,
      reputationTier: row.ethosTier,
      trustLevel: row.trustLevel,
      trustScore: deriveTrustScore(balanceRows[0]?.total ?? 0, row.ethosTier === 'restricted'),
      isStaff: row.isStaff,
      isSeedVerifier: row.isSeedVerifier,
      isSensitive: row.isSensitive,
      languages: row.languages,
      avatar: row.avatar ?? undefined,
      color: row.color,
      bio: row.bio ?? undefined,
      description: row.description ?? undefined,
      address: row.address ?? undefined,
      birthday: row.birthday ?? undefined,
      links: linksMetadata.map((link) => link.url),
      linksMetadata,
      locations,
      verifiedDomains: domainRows,
      accountExpiresAfterInactivityDays: row.accountExpiresAfterInactivityDays ?? undefined,
      privacySettings: {
        isPrivateAccount: row.privacyIsPrivateAccount,
        hideOnlineStatus: row.privacyHideOnlineStatus,
        hideLastSeen: row.privacyHideLastSeen,
        profileVisibility: row.privacyProfileVisibility,
        loginAlerts: row.privacyLoginAlerts,
        blockScreenshots: row.privacyBlockScreenshots,
        login: row.privacyLogin,
        biometricLogin: row.privacyBiometricLogin,
        showActivity: row.privacyShowActivity,
        allowTagging: row.privacyAllowTagging,
        allowMentions: row.privacyAllowMentions,
        hideReadReceipts: row.privacyHideReadReceipts,
        allowDirectMessages: row.privacyAllowDirectMessages,
        dataSharing: row.privacyDataSharing,
        locationSharing: row.privacyLocationSharing,
        analyticsSharing: row.privacyAnalyticsSharing,
        sensitiveContent: row.privacySensitiveContent,
        autoFilter: row.privacyAutoFilter,
        muteKeywords: row.privacyMuteKeywords,
        discoverableByEmail: row.privacyDiscoverableByEmail,
        discoverableByPhone: row.privacyDiscoverableByPhone,
        fediverseSharing: row.privacyFediverseSharing,
      },
      autoReply: {
        enabled: row.autoReplyEnabled,
        subject: row.autoReplySubject ?? undefined,
        body: row.autoReplyBody ?? undefined,
        startDate: row.autoReplyStartDate ?? undefined,
        endDate: row.autoReplyEndDate ?? undefined,
      },
      notificationPreferences: {
        pushEnabled: row.notificationPushEnabled,
        emailDigest: row.notificationEmailDigest,
        securityAlerts: row.notificationSecurityAlerts,
        marketingEmails: row.notificationMarketingEmails,
      },
      userPreferences: {
        language: row.preferenceLanguage ?? undefined,
        theme: row.preferenceTheme,
        reduceMotion: row.preferenceReduceMotion,
        timezone: row.preferenceTimezone ?? undefined,
        displayCurrency: row.preferenceDisplayCurrency ?? undefined,
      },
      themePreference:
        row.themePreferenceMode !== null && row.themePreferenceColorPreset !== null
          ? { mode: row.themePreferenceMode, colorPreset: row.themePreferenceColorPreset }
          : undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * Load a single account by id, as its owner sees it.
   */
  async getUserById(userId: string): Promise<SelfUserView | null> {
    const [row] = await getDb()
      .select(selfUserColumns)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row ? await toSelfUserView(row) : null;
  }

  /**
   * Load a single public profile row by id — inclusion-only projection.
   */
  async getPublicUserById(userId: string): Promise<PublicUserView | null> {
    userId = await resolveCanonicalUserId(userId);
    const [row] = await getDb()
      .select(publicUserColumns)
      .from(users)
      .where(and(eq(users.id, userId), visibleOrganizationIdentityPredicate()))
      .limit(1);
    return row ? await toPublicUserView(row) : null;
  }

  /**
   * The account's age band (ADR 0067), or `undefined` when it has no date of
   * birth. Reads the one protected column it derives from and returns only the
   * band.
   */
  async getAgeBand(userId: string): Promise<AgeBand | undefined> {
    const [row] = await getDb()
      .select({ dateOfBirth: users.dateOfBirth })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row?.dateOfBirth ? ageBandOf(row.dateOfBirth) : undefined;
  }

  /**
   * Get current authenticated user.
   *
   * Identical to {@link getUserById}; kept as its own name because the two
   * callers mean different things by it and the endpoint contracts differ.
   */
  async getCurrentUser(userId: string): Promise<SelfUserView | null> {
    return this.getUserById(userId);
  }

  /**
   * Update user profile.
   *
   * Filters the input to an allowlist, validates each field at the boundary
   * (display name, color/premium gate, account locales, expiry), then writes the
   * account row and its two child collections in ONE transaction — a profile
   * edit that touched `links` and `locations` must not be able to half-apply.
   */
  async updateUserProfile(
    userId: string,
    updates: ProfileUpdateInput,
    req?: Request,
  ): Promise<SelfUserView> {
    const db = getDb();

    const existing = await this.getUserById(userId);
    if (!existing) throw new Error('User not found');
    if (isRecord(updates.userPreferences) && 'displayCurrency' in updates.userPreferences) {
      const currency = updates.userPreferences.displayCurrency;
      if (currency !== 'USD' && currency !== 'EUR' && currency !== 'FAIR')
        throw new BadRequestError('Unsupported display currency', {
          field: 'userPreferences.displayCurrency',
        });
    }

    // Allowed fields for updates
    const allowedFields = [
      'name',
      'username',
      'avatar',
      'color',
      'bio',
      'pronouns',
      'description',
      'phone',
      'address',
      'birthday',
      'dateOfBirth',
      'linksMetadata',
      'locations',
      'languages',
      'accountExpiresAfterInactivityDays',
      'notificationPreferences',
      'userPreferences',
      'themePreference',
    ] as const;

    // Reject a native name the policy for the account's kind refuses. Federated
    // writes strip silently via `cleanAccountName`; native edits get a 400 so
    // the user corrects the name at the source. Runs BEFORE sanitization so the
    // validation sees the user's raw input.
    if (updates.name && typeof updates.name === 'object') {
      const name = updates.name;
      const refused = (['first', 'last', 'displayName'] as const).find((part) => {
        const value = name[part];
        return typeof value === 'string' && !isValidAccountName(value, existing.kind);
      });
      if (refused) {
        throw new BadRequestError(accountNameInvalidMessage(existing.kind), {
          field: `name.${refused}`,
          reason: accountNameInvalidKey(existing.kind),
        });
      }
    }

    // Sanitize text fields to prevent XSS
    const sanitizedUpdates = unifyBioWrite(
      sanitizeProfileUpdate(updates as Record<string, unknown>),
    ) as ProfileUpdateInput;

    // Filter and validate updates
    const filteredUpdates: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(sanitizedUpdates)) {
      if (!(allowedFields as readonly string[]).includes(key)) continue;

      if (key === 'avatar') {
        if (typeof value === 'string') {
          filteredUpdates.avatar = value;
        }
        continue;
      }

      // Pronouns name a person and come from a closed list. An organization, channel,
      // bot, project or community has none, so a change for one is refused, and a
      // value outside the list is refused rather than stored.
      if (key === 'pronouns' && value !== 'unspecified') {
        if (existing.kind !== 'personal')
          throw new BadRequestError('Pronouns apply to person accounts only', {
            field: 'pronouns',
          });
        if (!(PRONOUNS as readonly unknown[]).includes(value))
          throw new BadRequestError('Unknown pronouns', { field: 'pronouns' });
      }

      // Canonicalize the value into EXACTLY the form that will be persisted,
      // before it is validated or compared — see `normalizeProfileField`.
      const normalizedValue = normalizeProfileField(key, value, existing.kind);

      // A verified name stays as verified until it is verified again. Only a
      // CHANGE to first/last is refused (see `assertVerifiedNameUnchanged`).
      if (key === 'name') {
        assertVerifiedNameUnchanged(existing.nameVerifiedAt, existing.name, value, normalizedValue);
      }

      // Reserved colors are checked against the SAME normalized value the write
      // below persists (trim + lowercase), so ' oxy '/'OXY' cannot slip past the
      // gate. The rule itself lives in `utils/profileColor` because the account
      // graph writes this column too — see its header.
      if (key === 'color' && typeof normalizedValue === 'string') {
        if (!isAssignableUserColor(normalizedValue)) {
          throw new BadRequestError('Unknown color: a preset or a hex colour');
        }
        await assertColorNotReserved(normalizedValue, { accountId: userId, username: null });
      }

      // Account locales — the ONLY language field (no singular `language`). Each
      // entry must resolve to a supported BCP-47 locale; we persist the CANONICAL
      // `language-REGION` form (`normalizeLocale`) with order preserved and
      // duplicates dropped, and reject anything unsupported at the boundary with a
      // structured 400.
      if (key === 'languages') {
        if (!Array.isArray(value)) {
          throw new BadRequestError('languages must be an array of locale codes', {
            field: 'languages',
          });
        }
        const normalizedLocales: string[] = [];
        for (const entry of value) {
          const canonical = typeof entry === 'string' ? normalizeLocale(entry) : undefined;
          if (!canonical) {
            throw new BadRequestError('Unsupported locale', {
              field: 'languages',
              value: entry,
            });
          }
          if (!normalizedLocales.includes(canonical)) {
            normalizedLocales.push(canonical);
          }
        }
        filteredUpdates.languages = normalizedLocales;
        continue;
      }

      // The structured date of birth. `null` or `''` clears it — the same
      // "clear with blank" convention `blankToNull` gives every other
      // free-text field, extended to `null` too because a date has no
      // meaningful "blank string" of its own for a client to send.
      //
      // Independently settable from `birthday`: they are validated against
      // the SAME `dateOfBirthSchema` a `PUT /users/me` body would carry, but
      // there is no "set one, update the other" coupling. `birthday` stays
      // whatever free text existing readers already expect (`user.service`'s
      // module header — nothing in this codebase parses it), and a client
      // that only ever sends `dateOfBirth` going forward must not have its
      // legacy `birthday` text silently rewritten out from under it, nor vice
      // versa for a client that has not adopted the new field yet.
      if (key === 'dateOfBirth') {
        const current = existing.dateOfBirth ?? undefined;
        if (value === null || value === '') {
          // A date that was given stays given (ADR 0067): clearing it would
          // return the account to "unknown" and drop its protections.
          if (current !== undefined) {
            throw new ApiError(
              400,
              'A date of birth cannot be removed once it is set',
              DATE_OF_BIRTH_REFUSALS.locked,
              { field: 'dateOfBirth' },
            );
          }
          filteredUpdates.dateOfBirth = null;
          continue;
        }
        const parsed = dateOfBirthSchema.safeParse(value);
        if (!parsed.success) {
          throw new BadRequestError(parsed.error.issues[0].message, { field: 'dateOfBirth' });
        }
        if (parsed.data !== current) {
          const from = current === undefined ? undefined : ageBandOf(current);
          const to = ageBandOf(parsed.data);
          if (!isSelfServiceBandChange(from, to)) {
            throw new ApiError(
              400,
              'This change to the date of birth needs a reviewed correction',
              DATE_OF_BIRTH_REFUSALS.locked,
              { field: 'dateOfBirth' },
            );
          }
          // An account below the minimum unsupervised age is created under
          // supervision at sign-up; an existing account does not become one by
          // editing its profile. It enrols through supervision itself, which
          // takes the guardian's consent as well as the person's (ADR 0041).
          if (to === 'under13' && from !== 'under13') {
            throw new ApiError(
              400,
              'An account for someone under 13 is set up through supervision',
              DATE_OF_BIRTH_REFUSALS.supervisionRequired,
              { field: 'dateOfBirth' },
            );
          }
        }
        filteredUpdates.dateOfBirth = parsed.data;
        continue;
      }

      // Portable theme preference — validate the shape at the boundary and
      // persist EXACTLY `{ mode, colorPreset }` (trimmed preset), rejecting an
      // unknown mode or an empty preset with a structured 400.
      if (key === 'themePreference') {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          throw new BadRequestError('themePreference must be an object', {
            field: 'themePreference',
          });
        }
        const { mode, colorPreset } = value as Record<string, unknown>;
        if (mode !== 'light' && mode !== 'dark' && mode !== 'system') {
          throw new BadRequestError('themePreference.mode must be one of: light, dark, system', {
            field: 'themePreference',
          });
        }
        if (typeof colorPreset !== 'string' || colorPreset.trim().length === 0) {
          throw new BadRequestError('themePreference.colorPreset must be a non-empty string', {
            field: 'themePreference',
          });
        }
        const preset = normalizeUserColor(colorPreset);
        if (!isUserColorPreset(preset)) throw new BadRequestError('Unknown color preset');
        await assertColorNotReserved(preset, { accountId: userId, username: null });
        filteredUpdates.themePreference = { mode, colorPreset: preset };
        continue;
      }

      // Validate accountExpiresAfterInactivityDays
      if (key === 'accountExpiresAfterInactivityDays') {
        if (value !== null && value !== undefined) {
          const validValues = [30, 90, 180, 365];
          if (!validValues.includes(value as number)) {
            throw new Error('accountExpiresAfterInactivityDays must be 30, 90, 180, 365, or null');
          }
        }
      }

      // Assign other fields
      filteredUpdates[key] = normalizedValue;
    }

    // A username is a routing key (`/@alice`, `acct:alice@…`), not prose: it must
    // satisfy the ONE policy every write path enforces, which in particular
    // admits no whitespace at all. Only an actual CHANGE is validated: clients
    // that PUT the whole profile back echo the stored username, and a value that
    // predates this policy must not make an unrelated bio edit fail. That
    // asymmetry is the write-not-read rule in miniature, and it is deliberate.
    //
    // The policy is the one for the row's KIND, so a rename cannot strip the
    // label off a bot: `PUT /users/:userId` reaches every account, not only a
    // person's own. Reading the kind from the STORED row rather than the request
    // is what makes that true — `kind` is not a field this route may set, so a
    // caller cannot declare itself a person to escape the rule.
    // A profile shows at most PROFILE_LINKS_MAX links. Checked on every write that
    // carries the list, so a client cannot store more than the editor allows.
    if (Array.isArray(filteredUpdates.linksMetadata)) {
      const count = filteredUpdates.linksMetadata.length;
      if (count > PROFILE_LINKS_MAX) {
        throw new BadRequestError(`A profile can show at most ${PROFILE_LINKS_MAX} links`, {
          field: 'linksMetadata',
        });
      }
    }

    const nextUsername = filteredUpdates.username;
    if (typeof nextUsername === 'string' && nextUsername !== existing.username) {
      const parsed = usernameSchemaForAccountKind(existing.kind).safeParse(nextUsername);
      if (!parsed.success) throw usernameRefusal(parsed.error.issues[0].message);
    }

    // Validate uniqueness constraints
    await this.validateUniqueFields(userId, filteredUpdates);

    const columnUpdates = buildUserColumnUpdates(filteredUpdates);
    const locations = Array.isArray(filteredUpdates.locations)
      ? filteredUpdates.locations
      : undefined;
    const linksMetadata = Array.isArray(filteredUpdates.linksMetadata)
      ? filteredUpdates.linksMetadata
      : undefined;
    // Each link is a Clarity document: its URL is resolved here, before the
    // transaction, and only the document id is stored.
    const linkRows = linksMetadata
      ? await buildProfileLinkRows(userId, parseProfileLinkInputs(linksMetadata))
      : undefined;

    // The avatar is a use of a file by Oxy Accounts (ADR 0043 D4): resolved
    // before the transaction, its reference moves inside it.
    const avatarChanged = 'avatar' in columnUpdates;
    const profileMediaApplicationId = avatarChanged
      ? await resolveProfileMediaApplicationId()
      : null;
    if (avatarChanged && !profileMediaApplicationId) {
      // The profile edit still lands; `reconcile-profile-media-references`
      // repairs the reference once Oxy Accounts is seeded.
      logger.error('Profile avatar reference skipped: Oxy Accounts names no single application', {
        userId,
      });
    }

    // A colour saved is solved here, once: its palette is sent with the profile and the account
    // (`colorPalette`, `themePalette`), so an app draws it on its first frame.
    const savedColours = [
      typeof columnUpdates.color === 'string' ? columnUpdates.color : undefined,
      typeof columnUpdates.themePreferenceColorPreset === 'string'
        ? columnUpdates.themePreferenceColorPreset
        : undefined,
    ];
    if (savedColours.some((c) => c !== undefined)) await saveColorPalettes(savedColours);

    // One transaction: the account row and its two child collections either all
    // move or none do. There is no non-transactional fallback.
    await db.transaction(async (tx) => {
      if (Object.keys(columnUpdates).length > 0) {
        await tx.update(users).set(columnUpdates).where(eq(users.id, userId));
      }

      // Under the row lock the update above took: exactly the new avatar file
      // (when it is this account's own) is referenced, the replaced or cleared
      // one is not — and only stops being in use, never trashed (D5).
      if (profileMediaApplicationId) {
        await syncProfileAvatarReference(tx, {
          userId,
          avatar: (columnUpdates.avatar as string | null | undefined) ?? null,
          applicationId: profileMediaApplicationId,
        });
      }

      if (locations) {
        await tx.delete(userLocations).where(eq(userLocations.userId, userId));
        const rows = locations
          .map((entry, index) => toLocationRow(userId, entry, index))
          .filter((row): row is NonNullable<typeof row> => row !== null);
        if (rows.length > 0) {
          await tx.insert(userLocations).values(rows);
        }
      }

      if (linkRows) {
        await tx.delete(userLinkMetadata).where(eq(userLinkMetadata.userId, userId));
        if (linkRows.length > 0) {
          await tx.insert(userLinkMetadata).values(linkRows);
        }
      }
    });

    // Invalidate the in-memory user cache so the next session-bound lookup
    // (getUserBySession, validateSessionById) re-reads from Postgres and
    // serves the just-updated avatar/name/etc. Without this, the cache
    // returns the pre-write document and clients see their update silently
    // revert on the next refetch.
    userCache.invalidate(userId);

    // Log security events
    try {
      const updatedFields = Object.keys(filteredUpdates);

      if (updatedFields.length > 0) {
        await securityActivityService.logProfileUpdate(userId, updatedFields, req);
      }
    } catch (error) {
      // Don't fail the update if logging fails
      logger.error('Failed to log security event for profile update:', error);
    }

    const updated = await this.getUserById(userId);
    if (!updated) {
      throw new Error('User not found');
    }
    return updated;
  }

  /**
   * Validate the unique username.
   *
   * The lookup is written against the EXPRESSION its unique index is built on —
   * `lower(btrim(...))`, see `db/schema/users.ts`. A plain `username = $1` is
   * correct-looking, case-sensitive, and would let ` Alice ` through to fail as
   * a 500 on the constraint instead of a 400 here.
   *
   * The email is not a profile field: a verified sign-up sets it, the
   * account's security settings add, change or remove it with fresh proof
   * (ADR 0030 D9), and linking Commons removes it (ADR 0029 D3).
   */
  private async validateUniqueFields(
    userId: string,
    updates: Record<string, unknown>,
  ): Promise<void> {
    const db = getDb();

    const username = stringOrUndefined(updates.username);
    if (username) {
      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            sql`lower(btrim(${users.username})) = lower(btrim(${username}))`,
            ne(users.id, userId),
          ),
        )
        .limit(1);
      if (existing) {
        throw new Error('Username already exists');
      }
    }
  }

  /**
   * Get user followers with pagination and ordering
   */
  async getUserFollowers(
    userId: string,
    params: FollowGraphParams = {},
  ): Promise<PaginatedResponse<PublicUserProfile>> {
    const db = getDb();
    const limit = Math.min(params.limit || PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT);
    const offset = params.offset || 0;

    const { userIds: followerIds, total } = await paginateActiveFollowUserIds(
      db,
      inArray(userFollows.followedId, await getEquivalentUserIds(userId)),
      'followerId',
      limit,
      offset,
    );

    const followers = await loadPublicUsersInOrder(db, followerIds);

    return {
      data: followers.map((user) => this.formatUserResponse(user)),
      total,
      hasMore: offset + limit < total,
      limit,
      offset,
    };
  }

  /**
   * A COMMUNITY's moderators: the people its account graph says operate it —
   * its active members, direct and inherited, resolved by
   * {@link accountService.listMembers} (the roster the account gates admit),
   * never a second membership read. Public like the community itself: a forum
   * names who moderates it (Lemmy and Mbin publish the same list as the
   * `Group`'s `attributedTo` collection, which this is the source of).
   *
   * Any other kind is a 404 — a channel's members are the writers its
   * `signPosts` setting exists to keep undisclosed, and an organization's roster
   * is `members:read`-gated. Capped at {@link MAX_COMMUNITY_MODERATORS}.
   */
  async getCommunityModerators(communityId: string): Promise<PublicUserProfile[]> {
    const db = getDb();
    const [community] = await db
      .select({ kind: users.kind })
      .from(users)
      .where(eq(users.id, communityId))
      .limit(1);
    if (community?.kind !== 'community') {
      throw new NotFoundError('Community not found');
    }
    const members = await accountService.listMembers(communityId);
    const moderatorIds = [
      ...new Set(
        members.filter(({ row }) => row.status === 'active').map(({ row }) => row.memberUserId),
      ),
    ].slice(0, MAX_COMMUNITY_MODERATORS);
    const moderators = await loadPublicUsersInOrder(db, moderatorIds);
    return moderators.map((user) => this.formatUserResponse(user));
  }

  /**
   * Get user following with pagination and ordering
   */
  async getUserFollowing(
    userId: string,
    params: FollowGraphParams = {},
  ): Promise<PaginatedResponse<PublicUserProfile>> {
    const db = getDb();
    const limit = Math.min(params.limit || PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT);
    const offset = params.offset || 0;

    const { userIds: followingIds, total } = await paginateActiveFollowUserIds(
      db,
      inArray(userFollows.followerId, await getEquivalentUserIds(userId)),
      'followedId',
      limit,
      offset,
    );

    const following = await loadPublicUsersInOrder(db, followingIds);

    return {
      data: following.map((user) => this.formatUserResponse(user)),
      total,
      hasMore: offset + limit < total,
      limit,
      offset,
    };
  }

  /**
   * Get the MUTUAL followers between a viewer and a target user — "followers you
   * know": users U such that the VIEWER follows U AND U follows `targetUserId`.
   *
   * Optional-viewer semantics (the viewer id is always derived server-side from
   * the auth token by the route, never from a client param):
   * - No viewer (anonymous caller, or a service token with no user context) ⇒
   *   there is no "you follow" set, so the result is an empty page.
   * - A self-target (`viewerId === targetUserId`) has no mutuals with itself ⇒
   *   empty page.
   *
   * The viewer's following set is bounded to the same window the recommendation
   * pipeline uses (`MAX_FOLLOWING_FOR_MUTUALS`) so the `IN` stays small. The
   * returned page mirrors `getUserFollowers`: stable non-chronological order, public DTOs via
   * `formatUserResponse`, and the same `{ data, total, hasMore, limit, offset }`
   * shape.
   */
  async getUserMutuals(
    viewerId: string | undefined,
    targetUserId: string,
    params: FollowGraphParams = {},
  ): Promise<PaginatedResponse<PublicUserProfile>> {
    const db = getDb();
    const limit = Math.min(params.limit || PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT);
    const offset = params.offset || 0;

    const empty = (): PaginatedResponse<PublicUserProfile> => ({
      data: [],
      total: 0,
      hasMore: false,
      limit,
      offset,
    });

    // No viewer ⇒ no "you follow" set; self ⇒ no mutuals with yourself.
    if (!viewerId || viewerId === targetUserId) {
      return empty();
    }

    // 1. The viewer's following set V (bounded — mirrors the recommendations
    //    mutual-overlap window so the `IN` below stays small).
    const viewerFollowing = await db
      .select({ followedId: userFollows.followedId })
      .from(userFollows)
      .where(eq(userFollows.followerId, viewerId))
      .limit(MAX_FOLLOWING_FOR_MUTUALS);

    const followingIds = viewerFollowing.map((follow) => follow.followedId);
    if (followingIds.length === 0) {
      return empty();
    }

    // 2. Mutuals = the target's followers who are also in V.
    const { userIds: mutualIds, total } = await paginateActiveFollowUserIds(
      db,
      and(
        eq(userFollows.followedId, targetUserId),
        inArray(userFollows.followerId, followingIds),
      ) ?? sql`false`,
      'followerId',
      limit,
      offset,
    );
    if (total === 0) {
      return empty();
    }

    const mutuals = await loadPublicUsersInOrder(db, mutualIds);

    return {
      data: mutuals.map((user) => this.formatUserResponse(user)),
      total,
      hasMore: offset + limit < total,
      limit,
      offset,
    };
  }

  /**
   * Get the VIEWER's OWN mutual-follow user ids — the accounts the viewer follows
   * that ALSO follow the viewer back (a bidirectional follow edge). This is the
   * SELF intersection `following(viewer) ∩ followers(viewer)`.
   *
   * Distinct from {@link getUserMutuals} ("followers you know" about ANOTHER
   * profile, which returns hydrated DTOs and is empty for a self-target). This
   * method is lean and ids-only on purpose: it SEEDS Mention's "Mutuals" feed,
   * which then hydrates and ranks the mutuals' posts itself, so shipping bare ids
   * (not profile DTOs) keeps the payload small.
   *
   * The viewer id is ALWAYS derived server-side by the route (`resolveViewerId`),
   * never a client param. An anonymous caller (or a service token with no user
   * context) has no "you follow" set ⇒ empty. A viewer who follows nobody
   * short-circuits before the second query.
   *
   * Bounded by `MAX_MUTUAL_IDS`: both the following window scanned AND the number
   * of ids returned are capped, so the `IN` and the payload stay small. When the
   * viewer has more mutuals than the cap, the most-recently-established mutuals
   * are returned first (`created_at` desc).
   */
  async getMutualUserIds(
    viewerId: string | undefined,
    params: { limit?: number } = {},
  ): Promise<string[]> {
    if (!viewerId) {
      return [];
    }

    const db = getDb();
    const limit = Math.min(
      params.limit && params.limit > 0 ? params.limit : MAX_MUTUAL_IDS,
      MAX_MUTUAL_IDS,
    );

    // 1. The viewer's following set (bounded so the `IN` below stays small).
    const viewerFollowing = await db
      .select({ followedId: userFollows.followedId })
      .from(userFollows)
      .where(inArray(userFollows.followerId, await getEquivalentUserIds(viewerId)))
      .limit(MAX_MUTUAL_IDS);

    const followingIds = await expandEquivalentUserIds(
      viewerFollowing.map((follow) => follow.followedId),
    );
    if (followingIds.length === 0) {
      return [];
    }

    // 2. Of those, the accounts that follow the viewer BACK — the bidirectional
    //    edges — most-recently-established first.
    const mutualFollows = await db
      .select({ followerId: userFollows.followerId })
      .from(userFollows)
      .where(
        and(
          inArray(userFollows.followedId, await getEquivalentUserIds(viewerId)),
          inArray(userFollows.followerId, followingIds),
        ),
      )
      .orderBy(sql`${userFollows.createdAt} desc`, sql`${userFollows.id} desc`)
      .limit(limit);

    return filterDiscoverableUserIds(
      db,
      mutualFollows.map((follow) => follow.followerId),
    );
  }

  /**
   * Get the authenticated VIEWER's OWN social graph — the accounts they follow,
   * the subset who follow back (mutuals), and the accounts they have blocked or
   * restricted — as ONE ids-only payload.
   *
   * Consolidates four per-viewer graph reads consuming apps (Mention, Allo,
   * Homiio) previously made as separate round trips into a single service call,
   * so the consolidated `GET /users/me/graph` endpoint can serve (and cache) the
   * whole graph in one request. Each sub-read REUSES the existing logic: the same
   * following query as {@link getUserFollowing}, the same bidirectional
   * intersection as {@link getMutualUserIds}, and the same block/restriction
   * reads the privacy routes use. The four sub-reads run in PARALLEL — they are
   * independent queries.
   *
   * The viewer id is ALWAYS derived server-side by the route (`resolveViewerId`),
   * never a client param. An anonymous caller (or a service token with no user
   * context) has no graph ⇒ every list is empty.
   *
   * Every list is bounded (`MAX_FOLLOWING_IDS` / `MAX_MUTUAL_IDS` /
   * `MAX_BLOCKED_IDS`) so the queries and the payload stay small regardless of
   * how large the viewer's graph is. Bare ids only — no hydrated DTOs, no
   * `_count` — because the consumer hydrates/ranks itself.
   */
  async getViewerGraph(
    viewerId: string | undefined,
    opts: {
      followingLimit?: number;
      mutualLimit?: number;
      blockedLimit?: number;
    } = {},
  ): Promise<ViewerGraph> {
    if (!viewerId) {
      return { followingIds: [], mutualIds: [], blockedIds: [], restrictedIds: [] };
    }

    const db = getDb();
    const viewerIds = await getEquivalentUserIds(viewerId);
    const followingLimit = Math.min(
      opts.followingLimit && opts.followingLimit > 0 ? opts.followingLimit : MAX_FOLLOWING_IDS,
      MAX_FOLLOWING_IDS,
    );
    const blockedLimit = Math.min(
      opts.blockedLimit && opts.blockedLimit > 0 ? opts.blockedLimit : MAX_BLOCKED_IDS,
      MAX_BLOCKED_IDS,
    );

    const [followingPage, mutualIds, blockedIds, restrictedIds] = await Promise.all([
      // Following — same eligibility filter as getUserFollowing, ids-only.
      paginateActiveFollowUserIds(
        db,
        inArray(userFollows.followerId, viewerIds),
        'followedId',
        followingLimit,
        0,
      ).then((page) => page.userIds),

      // Mutuals — reuse the canonical bidirectional intersection so there is a
      // single source of truth for "mutual" semantics and caps.
      this.getMutualUserIds(viewerId, { limit: opts.mutualLimit }),

      // Blocked — the same read the privacy routes use, ids-only and bounded.
      db
        .select({ blockedId: blocks.blockedId })
        .from(blocks)
        .where(inArray(blocks.userId, viewerIds))
        .limit(blockedLimit)
        .then((rows) => rows.map((row) => row.blockedId)),

      // Restricted — the asymmetric counterpart of the block list, read the
      // same way. Delegated callers have no user token for `/privacy/restricted`
      // (that router is user-auth only), so this is the only server-side read
      // of the viewer's restrictions they can make.
      db
        .select({ restrictedId: restrictions.restrictedId })
        .from(restrictions)
        .where(inArray(restrictions.userId, viewerIds))
        .limit(blockedLimit)
        .then((rows) => rows.map((row) => row.restrictedId)),
    ]);

    const groups = await getEquivalentUserGroups([
      ...followingPage,
      ...mutualIds,
      ...blockedIds,
      ...restrictedIds,
    ]);
    const expand = (ids: string[]) => [...new Set(ids.flatMap((id) => groups[id] ?? [id]))];
    return {
      followingIds: expand(followingPage),
      mutualIds: expand(mutualIds),
      blockedIds: expand(blockedIds),
      restrictedIds: expand(restrictedIds),
    };
  }

  /**
   * Get the VIEWER's bounded "follows-of-follows" user ids — the union of the
   * accounts followed by the accounts the viewer follows (a two-hop walk of the
   * follow graph), MINUS the viewer's own follows and the viewer themselves.
   * This SEEDS Mention's friends-of-friends feed, which hydrates and ranks the
   * posts itself, so the payload is lean and ids-only — mirroring
   * {@link getMutualUserIds}.
   *
   * Bounded so the fan-out cannot blow up:
   *  - the viewer's following set (used for exclusion) is scanned most-recent
   *    first and capped at `MAX_FOLLOWS_OF_FOLLOWS_IDS`;
   *  - only the `MAX_FOF_FIRST_HOP` most-recent of those follows seed the second
   *    hop, so the `IN` over the follow table stays small no matter how many
   *    accounts the viewer follows;
   *  - the returned set is capped at `MAX_FOLLOWS_OF_FOLLOWS_IDS`.
   *
   * Ordering: candidates are ranked by how many of the viewer's sampled follows
   * follow each one (frequency — the strongest friends-of-friends signal), with
   * the most-recently-established edge breaking ties (recency).
   */
  async getFollowsOfFollowsIds(
    viewerId: string | undefined,
    params: { limit?: number } = {},
  ): Promise<string[]> {
    if (!viewerId) {
      return [];
    }

    const db = getDb();
    const limit = Math.min(
      params.limit && params.limit > 0 ? params.limit : MAX_FOLLOWS_OF_FOLLOWS_IDS,
      MAX_FOLLOWS_OF_FOLLOWS_IDS,
    );

    // 1. The viewer's following set, most-recent first. Bounded so both the
    //    exclusion set and the first-hop seed stay small.
    const viewerFollowing = await db
      .select({ followedId: userFollows.followedId })
      .from(userFollows)
      .where(eq(userFollows.followerId, viewerId))
      .orderBy(sql`${userFollows.createdAt} desc`, sql`${userFollows.id} desc`)
      .limit(MAX_FOLLOWS_OF_FOLLOWS_IDS);

    const followingIds = viewerFollowing.map((follow) => follow.followedId);
    if (followingIds.length === 0) {
      return [];
    }

    // 2. Seed the second hop with only the most-recent follows to cap the
    //    fan-out. Everything the viewer already follows, plus the viewer, is
    //    excluded from the result — a follow-of-follow the viewer already
    //    follows is not a recommendation.
    const firstHopIds = followingIds.slice(0, MAX_FOF_FIRST_HOP);
    const excludeIds = [viewerId, ...followingIds];

    // 3. Union of the accounts THOSE follows follow, ranked by how many of the
    //    viewer's follows follow each candidate (frequency), then recency.
    const rows = await db
      .select({
        id: userFollows.followedId,
        followerCount: sql<number>`count(*)::int`,
        lastFollowedAt: sql<Date>`max(${userFollows.createdAt})`,
      })
      .from(userFollows)
      .innerJoin(users, eq(users.id, userFollows.followedId))
      .where(
        and(
          inArray(userFollows.followerId, firstHopIds),
          notInArray(userFollows.followedId, excludeIds),
          discoverableUserPredicate(),
        ),
      )
      .groupBy(userFollows.followedId)
      .orderBy(sql`count(*) desc`, sql`max(${userFollows.createdAt}) desc`)
      .limit(limit);

    return rows.map((row) => row.id);
  }

  /**
   * Read the current follower/following totals for the two sides of a follow
   * edge. Called AFTER a follow/unfollow mutation so the returned counts reflect
   * the post-write state.
   *
   * A MEASUREMENT, not a cached counter, so these two numbers cannot disagree
   * with the edges.
   */
  private async readFollowCounts(targetId: string, followerId: string): Promise<FollowCounts> {
    const db = getDb();
    // Both groups in ONE read (the group function answers each seed on its own,
    // so batching them changes nothing but the round trips), then both counts
    // together. Before, the two group reads ran one after the other, and for a
    // profile's own stats (`targetId === followerId`) they were the same read.
    const groups = await getEquivalentUserGroups(
      targetId === followerId ? [targetId] : [targetId, followerId],
    );
    const [followers, following] = await Promise.all([
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(userFollows)
        .where(inArray(userFollows.followedId, groups[targetId] ?? [targetId])),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(userFollows)
        .where(inArray(userFollows.followerId, groups[followerId] ?? [followerId])),
    ]);

    return {
      followers: followers[0]?.n ?? 0,
      following: following[0]?.n ?? 0,
    };
  }

  /** Whether both ids name a real account. */
  private async bothUsersExist(a: string, b: string): Promise<boolean> {
    const rows = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, [a, b]));
    return rows.length === 2;
  }

  /**
   * Idempotently follow `targetId` as `followerId`.
   *
   * Goes through the follow command (`followAccounts`), so the relationship,
   * its `follow.created` event and the `user_follows` projection are written
   * together — the account routes, MCP and the federation bridge share the one
   * graph v2 follows write. "Already following" is judged on the account graph
   * across equivalent identities, as every read does.
   */
  async followUser(
    followerId: string,
    targetId: string,
    options: { cause?: FollowEventCause; source?: 'app' | 'federation_inbound' } = {},
  ): Promise<FollowUserResult> {
    if (followerId === targetId) {
      throw new Error('Cannot follow yourself');
    }

    if (!(await this.bothUsersExist(followerId, targetId))) {
      throw new Error('User not found');
    }

    if (await this.isFollowing(followerId, targetId))
      return { created: false, counts: await this.readFollowCounts(targetId, followerId) };
    const { created } = await followAccounts({ followerId, followedIds: [targetId], ...options });

    const counts = await this.readFollowCounts(targetId, followerId);
    return { created: created.length > 0, counts };
  }

  /**
   * Idempotently unfollow `targetId` as `followerId` (every equivalent identity
   * of both), through the follow command (`unfollowAccounts`): the
   * relationships go with a `follow.removed` event each, and the projection
   * with them. Unfollowing an edge that does not exist is a safe no-op.
   */
  async unfollowUser(
    followerId: string,
    targetId: string,
    options: { cause?: FollowEventCause } = {},
  ): Promise<UnfollowUserResult> {
    if (followerId === targetId) {
      throw new Error('Cannot follow yourself');
    }

    if (!(await this.bothUsersExist(followerId, targetId))) {
      throw new Error('User not found');
    }

    const { removed } = await unfollowAccounts({ followerId, followedIds: [targetId], ...options });

    const counts = await this.readFollowCounts(targetId, followerId);
    return { removed: removed.length > 0, counts };
  }

  /**
   * Follow or unfollow a user, toggling on the current relationship. Thin
   * dispatcher over the idempotent `followUser` / `unfollowUser` primitives.
   */
  async toggleFollow(currentUserId: string, targetUserId: string): Promise<FollowActionResult> {
    if (await this.isFollowing(currentUserId, targetUserId)) {
      const { counts } = await this.unfollowUser(currentUserId, targetUserId);
      return { action: 'unfollow', counts };
    }

    const { counts } = await this.followUser(currentUserId, targetUserId);
    return { action: 'follow', counts };
  }

  /**
   * Follow many users in a single batched operation.
   *
   * Follow-only and idempotent: users already followed stay followed and are
   * never toggled/unfollowed. One bad id never fails the whole batch — every
   * deduped candidate gets an entry in the returned `results` array.
   *
   * Efficiency: at most one batched query for existing follows, one for user
   * existence, and ONE bulk insert — regardless of how many targets are
   * supplied. Does NOT loop over `toggleFollow`.
   *
   * @param currentUserId The follower (authenticated user) id.
   * @param targetUserIds Candidate user ids to follow (may contain duplicates,
   *   the caller's own id, or ids that name no account).
   * @returns Per-target results and the count of NEWLY created follows.
   */
  async bulkFollow(currentUserId: string, targetUserIds: string[]): Promise<BulkFollowResult> {
    const db = getDb();

    // Dedupe while preserving first-seen order, and drop the caller's own id
    // (cannot self-follow). The deduped list drives the results array.
    const candidateIds = dedupeTargetIds(currentUserId, targetUserIds);

    if (candidateIds.length === 0) {
      return { results: [], followedCount: 0 };
    }

    // ONE batched query for follows that already exist.
    const existingFollows = await db
      .select({ followedId: userFollows.followedId })
      .from(userFollows)
      .where(
        and(
          inArray(userFollows.followerId, await getEquivalentUserIds(currentUserId)),
          inArray(userFollows.followedId, await expandEquivalentUserIds(candidateIds)),
        ),
      );
    const alreadyFollowedIds = new Set(
      await expandEquivalentUserIds(existingFollows.map((row) => row.followedId)),
    );

    // ONE batched query to verify which candidates correspond to real users.
    const existingUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, candidateIds));
    const existingUserIds = new Set(existingUsers.map((row) => row.id));

    // Candidates that exist and are not yet followed are the insert set.
    const toInsertIds = candidateIds.filter(
      (id) => existingUserIds.has(id) && !alreadyFollowedIds.has(id),
    );

    let newlyFollowedIds: string[] = [];
    const racedDuplicateIds = new Set<string>();

    if (toInsertIds.length > 0) {
      // ONE command for the whole batch (one transaction, set-based writes).
      // A row that lost a concurrency race simply does not come back as
      // created — no error to classify. Caches are invalidated inside.
      newlyFollowedIds = (
        await followAccounts({ followerId: currentUserId, followedIds: toInsertIds })
      ).created;
      const newlySet = new Set(newlyFollowedIds);
      for (const id of toInsertIds) {
        if (!newlySet.has(id)) racedDuplicateIds.add(id);
      }
    }

    const newlyFollowedSet = new Set(newlyFollowedIds);
    const results: BulkFollowEntry[] = candidateIds.map((userId) => {
      if (newlyFollowedSet.has(userId)) {
        return { userId, success: true, alreadyFollowing: false };
      }
      if (alreadyFollowedIds.has(userId) || racedDuplicateIds.has(userId)) {
        return { userId, success: true, alreadyFollowing: true };
      }
      // Names no account.
      return { userId, success: false, alreadyFollowing: false };
    });

    return { results, followedCount: newlyFollowedIds.length };
  }

  /**
   * Unfollow many users in a single batched operation.
   *
   * Unfollow-only and idempotent: ids that are not currently followed are left
   * untouched and reported as already in the desired (not-following) state.
   *
   * Efficiency: ONE `DELETE ... RETURNING` regardless of how many targets are
   * supplied. RETURNING names exactly the rows THIS call removed, so no
   * per-target statement is needed to attribute the result under a race.
   *
   * @param currentUserId The follower (authenticated user) id.
   * @param targetUserIds Candidate user ids to unfollow (may contain duplicates
   *   or the caller's own id).
   * @returns Per-target results and the count of follows actually removed.
   */
  async bulkUnfollow(currentUserId: string, targetUserIds: string[]): Promise<BulkUnfollowResult> {
    const candidateIds = dedupeTargetIds(currentUserId, targetUserIds);

    if (candidateIds.length === 0) {
      return { results: [], unfollowedCount: 0 };
    }

    // ONE command: the relationships (with their events) and the projection,
    // in one transaction. `removed` names exactly the edges THIS call deleted.
    // Caches are invalidated inside.
    const actuallyRemovedIds = (
      await unfollowAccounts({ followerId: currentUserId, followedIds: candidateIds })
    ).removed;

    const removedSet = new Set(await expandEquivalentUserIds(actuallyRemovedIds));
    const results: BulkUnfollowEntry[] = candidateIds.map((userId) => ({
      userId,
      success: true,
      wasFollowing: removedSet.has(userId),
    }));

    return { results, unfollowedCount: results.filter((result) => result.wasFollowing).length };
  }

  /**
   * Purge every social-graph edge touching a user.
   *
   * Shared by `DELETE /users/me` (self-delete) and `deleteFederatedActor`
   * (federation teardown). Does NOT delete the account row — callers own that.
   *
   * The foreign keys would cascade all of this on delete; the method still
   * exists because federation teardown purges the graph WITHOUT deleting the
   * account, and because the counterparties' caches have to be invalidated by
   * name — a cascade tells nobody whose graph just changed.
   */
  async purgeUserSocialGraph(
    userId: string,
    db: DatabaseOrTransaction = getDb(),
  ): Promise<{ followEdgesRemoved: number }> {
    // The relationships behind the projection go too, with their events, so
    // the v2 graph never keeps a follow the account graph just dropped.
    await removeAccountRelationships(db, userId);

    const removedEdges = await db
      .delete(userFollows)
      .where(or(eq(userFollows.followerId, userId), eq(userFollows.followedId, userId)))
      .returning({
        followerId: userFollows.followerId,
        followedId: userFollows.followedId,
      });

    const counterpartyIds = new Set<string>();
    for (const edge of removedEdges) {
      counterpartyIds.add(edge.followerId === userId ? edge.followedId : edge.followerId);
    }
    counterpartyIds.delete(userId);

    await Promise.all([
      db.delete(blocks).where(or(eq(blocks.userId, userId), eq(blocks.blockedId, userId))),
      db
        .delete(restrictions)
        .where(or(eq(restrictions.userId, userId), eq(restrictions.restrictedId, userId))),
    ]);

    blockCache.invalidateUser(userId);
    restrictCache.invalidateUser(userId);
    // The subject's account is going away — that IS an identity change, so it
    // broadcasts. The counterparties only lose an edge, so they do not.
    userCache.invalidate(userId);
    for (const counterpartyId of counterpartyIds) {
      userCache.invalidate(counterpartyId, 'graph');
    }
    await Promise.all([userId, ...counterpartyIds].map((id) => graphCache.invalidate(id)));

    return { followEdgesRemoved: removedEdges.length };
  }

  /**
   * HARD-DELETE a dead federated actor and purge its entire follow graph.
   *
   * This is the irreversible teardown behind `POST /federation/actor-delete`:
   * when a remote fediverse account is permanently gone (410) the caller purges
   * the corresponding Oxy identity AND every social-graph edge it left behind.
   *
   * CALLER CONTRACT: the route MUST have already loaded the user and confirmed
   * `type === 'federated'` before calling this — this method performs
   * destructive writes and only re-asserts the guard atomically on the final
   * delete (`where id = $1 and type = 'federated'`), never on the graph purge.
   * It must never be called for a local/agent/automated account.
   *
   * @param oxyUserId The federated actor's Oxy user id.
   * @returns The number of follow-graph edges removed.
   */
  async deleteFederatedActor(oxyUserId: string): Promise<{ followEdgesRemoved: number }> {
    return getDb().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('external-identity-registry'))`);
      const [subject] = await tx
        .select({ type: users.type })
        .from(users)
        .where(eq(users.id, oxyUserId))
        .for('update');
      if (subject?.type !== 'federated') throw new BadRequestError('Federated user not found');
      const members = await getEquivalentUserIds(oxyUserId, tx);
      const actors = await tx
        .select({ uri: externalIdentityActors.actorUri })
        .from(externalIdentityActors)
        .innerJoin(
          externalIdentities,
          eq(externalIdentities.canonicalAcct, externalIdentityActors.canonicalAcct),
        )
        .where(eq(externalIdentities.userId, oxyUserId))
        .limit(2);
      if (members.length > 1 || actors.length > 1)
        throw new ConflictError('Cannot delete an identity with surviving aliases');
      const { followEdgesRemoved } = await this.purgeUserSocialGraph(oxyUserId, tx);
      await tx.delete(users).where(and(eq(users.id, oxyUserId), eq(users.type, 'federated')));
      return { followEdgesRemoved };
    });
  }

  /**
   * Check if current user is following target user
   */
  async isFollowing(currentUserId: string, targetUserId: string): Promise<boolean> {
    const [row] = await getDb()
      .select({ id: userFollows.id })
      .from(userFollows)
      .where(
        and(
          inArray(userFollows.followerId, await getEquivalentUserIds(currentUserId)),
          inArray(userFollows.followedId, await getEquivalentUserIds(targetUserId)),
        ),
      )
      .limit(1);
    return !!row;
  }

  /**
   * Resolve the authenticated viewer's relationship to a target profile in ONE
   * indexed query.
   *
   * Returns both directional flags: `isFollowing` (viewer → target) and
   * `followsYou` (target → viewer). Both edges are read with a single query
   * whose two `OR` branches each hit the
   * `user_follows_follower_id_followed_id_key` unique index as a point lookup —
   * so this stays O(1) index work, not a scan, and adds no round-trip to the
   * profile fetch that already loads the target row.
   *
   * The caller is responsible for skipping this on a self-view (`viewerId ===
   * targetId`) and for omitting the field entirely on anonymous requests.
   *
   * @param viewerId The authenticated viewer's user id.
   * @param targetId The fetched profile's user id.
   * @returns `{ isFollowing, followsYou }`.
   */
  async getViewerRelationship(viewerId: string, targetId: string): Promise<UserRelationship> {
    const groups = await getEquivalentUserGroups([viewerId, targetId]);
    const viewerIds = groups[viewerId];
    const targetIds = groups[targetId];
    const edges = await getDb()
      .select({
        followerId: userFollows.followerId,
        followedId: userFollows.followedId,
      })
      .from(userFollows)
      .where(
        or(
          and(
            inArray(userFollows.followerId, viewerIds),
            inArray(userFollows.followedId, targetIds),
          ),
          and(
            inArray(userFollows.followerId, targetIds),
            inArray(userFollows.followedId, viewerIds),
          ),
        ),
      );

    let isFollowing = false;
    let followsYou = false;
    for (const edge of edges) {
      if (viewerIds.includes(edge.followerId) && targetIds.includes(edge.followedId)) {
        isFollowing = true;
      }
      if (targetIds.includes(edge.followerId) && viewerIds.includes(edge.followedId)) {
        followsYou = true;
      }
    }

    return { isFollowing, followsYou };
  }

  /**
   * Batch follow-status resolution for the authenticated viewer.
   *
   * Returns a boolean for EVERY requested target id: `true` when the viewer
   * follows that user, `false` otherwise. An anonymous viewer or an empty id set
   * resolves to all-`false` with no query.
   *
   * Efficiency contract: at most ONE indexed query regardless of N — keyed on
   * `(follower_id, followed_id in (…))`, the same axis `isFollowing` uses.
   * Built to replace N per-button `GET /users/:id/follow-status` requests with a
   * single round-trip.
   *
   * @param currentUserId The authenticated viewer (follower) id.
   * @param targetIds Candidate user ids to check (may contain duplicates).
   * @returns A map of every requested id → whether the viewer follows it.
   */
  async getFollowingStatuses(
    currentUserId: string,
    targetIds: string[],
  ): Promise<Record<string, boolean>> {
    // Dedupe requested ids preserving first-seen order; every requested id must
    // appear in the result (default false).
    const seen = new Set<string>();
    const requestedIds: string[] = [];
    for (const rawId of targetIds) {
      if (typeof rawId !== 'string') continue;
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      requestedIds.push(id);
    }

    const statuses: Record<string, boolean> = Object.create(null);
    for (const id of requestedIds) {
      statuses[id] = false;
    }

    // Anonymous viewer or nothing to check → all false, no query.
    if (!currentUserId || requestedIds.length === 0) {
      return statuses;
    }

    const groups = await getEquivalentUserGroups(requestedIds);
    const expanded = [...new Set(Object.values(groups).flat())];
    const follows = await getDb()
      .select({ followedId: userFollows.followedId })
      .from(userFollows)
      .where(
        and(
          inArray(userFollows.followerId, await getEquivalentUserIds(currentUserId)),
          inArray(userFollows.followedId, expanded),
        ),
      );

    for (const follow of follows) {
      for (const id of requestedIds)
        if (groups[id]?.includes(follow.followedId)) statuses[id] = true;
    }

    return statuses;
  }

  /**
   * Batch-resolve PUBLIC user DTOs for a set of ids.
   *
   * Returns the SAME shape as `GET /users/:id` (`formatUserResponse`), including
   * canonical `name.displayName` and an `_count: { followers, following }` block
   * for every returned user. Designed for server-to-server fan-out (e.g. Mention
   * feed hydration) so callers avoid N+1 `GET /users/:id` round-trips.
   *
   * Efficiency contract: three queries regardless of non-empty batch size:
   * identity groups, identity actors, and public profiles. The two follow totals
   * ride the profile query as correlated aggregates.
   *
   * Resilient to bad input: ids that match no user are silently dropped — the
   * result only contains resolved users. Order is NOT guaranteed to match the
   * input order.
   *
   * @param ids - Candidate user ids.
   * @returns Array of public user DTOs, each with `_count`.
   */
  async getUsersByIds(
    ids: string[],
    include: readonly UsersByIdsInclude[] = USERS_BY_IDS_INCLUDES,
  ): Promise<PublicUserProfile[]> {
    const requested = ids.filter((id) => typeof id === 'string' && id.length > 0);
    const groups = await getEquivalentUserGroups(requested);
    const members = equivalentGroupMembers(groups);
    if (members.length === 0) {
      return [];
    }

    const wantCounts = include.includes('counts');
    const wantLinks = include.includes('links');
    // The identities and the profile rows both need only the groups, so they are
    // read together: one round trip where it was two in a row. The rows are read
    // for every MEMBER, a superset of the canonical ids the identities resolve
    // to (a seed's group contains it, and its canonical is a member), and are
    // narrowed to those ids below — the same rows the canonical-id read
    // returned, in the same relative order.
    const [identityUsers, memberRows] = await Promise.all([
      resolveExternalIdentityUsersInGroups(requested, groups),
      getDb()
        .select({
          ...(wantLinks ? publicUserColumns : publicUserColumnsWithoutLinks),
          ...(wantCounts ? publicUserFollowCounts : {}),
        })
        .from(users)
        .where(and(inArray(users.id, members), discoverableUserPredicate())),
    ]);
    const candidateIds = new Set([...identityUsers.values()].map((identity) => identity.userId));
    const rows = memberRows.filter((row) => candidateIds.has(row.id));

    const identityByCanonical = new Map(
      [...identityUsers.values()].map((identity) => [identity.userId, identity]),
    );
    return Promise.all(
      rows.map(async (row) => {
        const identity = identityByCanonical.get(row.id);
        const stats =
          row.followersCount !== undefined && row.followingCount !== undefined
            ? { followers: row.followersCount, following: row.followingCount }
            : undefined;
        return {
          ...this.formatUserResponse(await toPublicUserView(row, { links: wantLinks }), stats),
          externalIdentities: identity?.externalIdentities ?? [],
          redirectedUserIds: identity?.redirectedUserIds ?? [],
        };
      }),
    );
  }

  async withExternalIdentities<T extends PublicUserProfile>(profile: T) {
    return { ...profile, ...(await this.externalIdentitiesOf(profile.id ?? '')) };
  }

  /**
   * The two fields {@link withExternalIdentities} adds, for a profile id, so a
   * route can read them alongside its other reads instead of after them.
   */
  async externalIdentitiesOf(profileId: string) {
    const identity = (await resolveExternalIdentityUsers([profileId])).get(profileId);
    return {
      externalIdentities: identity?.externalIdentities ?? [],
      redirectedUserIds: identity?.redirectedUserIds ?? [],
    };
  }

  /**
   * Get user statistics (followers, following)
   */
  async getUserStats(userId: string): Promise<UserStatistics> {
    return this.readFollowCounts(userId, userId);
  }

  /**
   * Format user response with stats.
   *
   * Reads only PUBLIC profile fields; the four owner-only ones are gated behind
   * `includePrivateFields`. A source must therefore be produced by a query that
   * covers them — `publicUserColumns` for list queries, `selfUserColumns` for
   * the single-user self reads — otherwise the unselected fields serialize as
   * `undefined` with no error anywhere.
   */
  formatUserResponse(
    user: UserResponseSource,
    stats?: UserStatistics,
    options: { includePrivateFields?: boolean } = {},
  ): PublicUserProfile {
    // The load-bearing identity fields (`id`, `name`, `username`, `avatar`) come
    // from the SHARED `userIdentityFields` definer, so this serializer can never
    // diverge from the public/self/recommendation serializers on them. In
    // particular the DTO `id` is ALWAYS the stable account id, never the
    // publicKey: the social graph the whole ecosystem keys on (`Post.oxyUserId`,
    // follow edges, client follow-state maps) is anchored on it, so a
    // key-anchored account keeps `id === _id`.
    const identity = userIdentityFields(user);
    if (!identity.id) {
      throw new Error('User must have an _id');
    }

    const response: PublicUserProfile = {
      id: identity.id,
      username: identity.username,
      name: identity.name,
      avatar: identity.avatar,
      ...(identity.character ? { character: identity.character } : {}),
      verified: typeof user.verified === 'boolean' ? user.verified : undefined,
      bio: stringOrUndefined(user.bio),
      pronouns: stringOrUndefined(user.pronouns),
      description: stringOrUndefined(user.description),
      color: stringOrUndefined(user.color),
      links:
        Array.isArray(user.linksMetadata) && user.linksMetadata.length > 0
          ? user.linksMetadata.map((link) => link.url)
          : undefined,
      linksMetadata: Array.isArray(user.linksMetadata) ? user.linksMetadata : undefined,
      createdAt: user.createdAt instanceof Date ? user.createdAt : undefined,
      updatedAt: user.updatedAt instanceof Date ? user.updatedAt : undefined,
      // The ONE gate column this serializer emits, and the exception is deliberate:
      // consuming apps rank accounts and have no other way to ask how much standing
      // an account has. It costs no query — `publicUserColumns` already selects it
      // and `selfUserColumns` spreads that set — and it discloses nothing a reader
      // could not already infer, because `restricted` never reaches this serializer:
      // `discoverableUserPredicate()` excludes those rows from every list read and
      // `GET /users/:userId` 404s on them. The observable range is therefore
      // `new | trusted | high_trust | verified`.
      ethosTier: stringOrUndefined(user.ethosTier),
      // Deprecated: the former name of `ethosTier`, still read by clients.
      reputationTier: stringOrUndefined(user.ethosTier),
      trustLevel: trustLevelSchema.safeParse(user.trustLevel).data,
      trustScore: trustScoreSchema.safeParse(user.trustScore).data,
    };

    if (options.includePrivateFields) {
      if (isRecord(user.userPreferences)) {
        const currency = user.userPreferences.displayCurrency;
        if (currency === 'USD' || currency === 'EUR' || currency === 'FAIR')
          response.userPreferences = { displayCurrency: currency };
      }
      response.languages = Array.isArray(user.languages)
        ? user.languages.filter((locale): locale is string => typeof locale === 'string')
        : [];
      response.phone = stringOrUndefined(user.phone);
      response.address = stringOrUndefined(user.address);
      response.birthday = stringOrUndefined(user.birthday);
      // The structured date of birth — owner-only, exactly like the three
      // fields above, and for the same reason (`db/schema/protectedColumns.ts`).
      const dateOfBirth = stringOrUndefined(user.dateOfBirth);
      response.dateOfBirth = dateOfBirth;
      // Derived from `dateOfBirth` on EVERY read (see `computeIsAdult`'s own
      // comment for why this is never stored) rather than read from a column,
      // and `undefined` — not `false` — when there is no birthdate to derive
      // it from, so a consumer can tell "unknown" from "confirmed minor".
      response.isAdult = dateOfBirth ? computeIsAdult(dateOfBirth) : undefined;
      // The band the same date falls in (ADR 0067), with the same "absent
      // means unknown" rule.
      response.ageBand = dateOfBirth ? ageBandOf(dateOfBirth) : undefined;
      // When the legal name was verified (the lock on editing it). Owner-only:
      // the date a name was verified says how the account was vetted. `null`
      // while the name is editable.
      response.nameVerifiedAt = isoInstantOrNull(user.nameVerifiedAt);
      // The saved places, and the one a profile shows. Owner-only as well: where
      // someone lives or works is theirs, and nothing here says they publish it.
      if (Array.isArray(user.locations)) {
        response.locations = user.locations;
        response.primaryLocation = primaryLocationOf(user.locations);
      }
      // Portable theme preference — a personal setting, so it rides ONLY the
      // self payload (`GET /users/me`, `PUT /users/me`), which is what cold boot
      // loads. Gated with the other private fields so it never leaks onto other
      // users' public profile fetches. Omitted when unset (consumers keep their
      // own default).
      const themePreference =
        toThemePreference(user.themePreference) ??
        toThemePreference({
          mode: user.themePreferenceMode,
          colorPreset: user.themePreferenceColorPreset,
        });
      if (themePreference) {
        response.themePreference = themePreference;
      }
    }

    if (user.type) {
      response.type = user.type;
    }
    // Account-graph classification, on EVERY public profile row. This is the
    // field a consumer rendering authored content reads to tell a channel's post
    // from a person's; without it the only signal would be a second identity
    // carried alongside the author, which is exactly what modelling a channel as
    // an account removes. Orthogonal to `type` — both ride the DTO.
    if (isAccountKind(user.kind)) {
      response.kind = user.kind;
    }
    const federation = user.federation ?? flatFederation(user);
    if (federation) {
      response.federation = federation;
    }
    response.isFederated = deriveIsFederated(user.type);
    // Public, derived: whether this account participates in fediverse sharing.
    // Intentionally public (like isFederated) — the state is observable anyway
    // (the AP actor 404s when off). The rest of the privacy settings stay private.
    const privacySettings = isRecord(user.privacySettings) ? user.privacySettings : undefined;
    const fediverseSharing =
      privacySettings && 'fediverseSharing' in privacySettings
        ? privacySettings.fediverseSharing
        : user.privacyFediverseSharing;
    response.fediverseSharing = fediverseSharing !== false;
    // Public, derived: whether the account is private. Public because people already see a private
    // account's lock on its profile; a consumer deciding whether a profile page may be indexed
    // (gemies.ai's `/@<handle>`) reads it. Emitted only when the source carried the setting: absent
    // means "not known", never "public". The rest of the privacy settings stay private.
    const isPrivateAccount =
      privacySettings && 'isPrivateAccount' in privacySettings
        ? privacySettings.isPrivateAccount
        : user.privacyIsPrivateAccount;
    if (typeof isPrivateAccount === 'boolean') {
      response.isPrivateAccount = isPrivateAccount;
    }

    if (stats) {
      response._count = stats;
    }

    return response;
  }
}

/**
 * Dedupe target ids preserving first-seen order and drop the caller's own id.
 *
 * There is no id-FORMAT filter: a `text` id that names no account simply
 * matches nothing, and its per-target result entry is `success: false`.
 */
function dedupeTargetIds(currentUserId: string, targetUserIds: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const rawId of targetUserIds) {
    if (typeof rawId !== 'string') continue;
    const id = rawId.trim();
    if (!id || id === currentUserId || seen.has(id)) continue;
    seen.add(id);
    deduped.push(id);
  }
  return deduped;
}

/**
 * `bio` is the account's one bio; `description` is its deprecated mirror, kept for
 * one release so a client that still reads `description` sees the same text. A write
 * naming either key writes BOTH with one value: `bio` wins when both are present and
 * differ, and a blank value clears both. A write naming neither is untouched.
 * Expects already-sanitized values, so the two columns hold identical text.
 */
function unifyBioWrite(updates: Record<string, unknown>): Record<string, unknown> {
  const bio =
    typeof updates.bio === 'string'
      ? updates.bio
      : typeof updates.description === 'string'
        ? updates.description
        : undefined;
  return bio === undefined ? updates : { ...updates, bio, description: bio };
}

/**
 * Map the validated profile-update allowlist onto `users` columns.
 *
 * The wire's nested objects (`name`, `notificationPreferences`,
 * `userPreferences`, `themePreference`) are flat columns, so this is where
 * the wire's nesting is unwound — the mirror image of `toPublicUserView`. Only
 * keys the caller supplied are written; a partial `userPreferences` leaves the
 * fields it omitted untouched.
 */
function buildUserColumnUpdates(filtered: Record<string, unknown>): Record<string, unknown> {
  const set: Record<string, unknown> = {};

  if (isRecord(filtered.name)) {
    const name = filtered.name as NameParts;
    if ('first' in name) set.nameFirst = blankToNull(name.first);
    if ('last' in name) set.nameLast = blankToNull(name.last);
    // `blankToNull` is what lets a caller CLEAR the explicit name and fall back
    // to the composed `first`/`last` — the same semantics the other two halves
    // already had.
    if ('displayName' in name) set.nameDisplay = blankToNull(name.displayName);
  }
  if (typeof filtered.username === 'string') set.username = blankToNull(filtered.username);
  if (typeof filtered.avatar === 'string') set.avatar = blankToNull(filtered.avatar);
  if (typeof filtered.color === 'string') set.color = filtered.color;
  if (typeof filtered.bio === 'string') set.bio = blankToNull(filtered.bio);
  if (typeof filtered.pronouns === 'string') set.pronouns = filtered.pronouns;
  if (typeof filtered.description === 'string') set.description = blankToNull(filtered.description);
  if (typeof filtered.phone === 'string') set.phone = blankToNull(filtered.phone);
  if (typeof filtered.address === 'string') set.address = blankToNull(filtered.address);
  if (typeof filtered.birthday === 'string') set.birthday = blankToNull(filtered.birthday);
  // Already validated (real calendar date, in range) or explicitly nulled by
  // the `dateOfBirth` block in `updateUserProfile` above — nothing left to do
  // here but pass the decided value through.
  if ('dateOfBirth' in filtered) {
    set.dateOfBirth = typeof filtered.dateOfBirth === 'string' ? filtered.dateOfBirth : null;
  }
  if (Array.isArray(filtered.languages)) set.languages = filtered.languages;
  if ('accountExpiresAfterInactivityDays' in filtered) {
    const days = filtered.accountExpiresAfterInactivityDays;
    set.accountExpiresAfterInactivityDays = typeof days === 'number' ? days : null;
  }

  if (isRecord(filtered.notificationPreferences)) {
    const prefs = filtered.notificationPreferences;
    if (typeof prefs.pushEnabled === 'boolean') set.notificationPushEnabled = prefs.pushEnabled;
    if (typeof prefs.emailDigest === 'boolean') set.notificationEmailDigest = prefs.emailDigest;
    if (typeof prefs.securityAlerts === 'boolean')
      set.notificationSecurityAlerts = prefs.securityAlerts;
    if (typeof prefs.marketingEmails === 'boolean')
      set.notificationMarketingEmails = prefs.marketingEmails;
  }

  if (isRecord(filtered.userPreferences)) {
    const prefs = filtered.userPreferences;
    if (typeof prefs.language === 'string') set.preferenceLanguage = blankToNull(prefs.language);
    if (prefs.theme === 'light' || prefs.theme === 'dark' || prefs.theme === 'system') {
      set.preferenceTheme = prefs.theme;
    }
    if (typeof prefs.reduceMotion === 'boolean') set.preferenceReduceMotion = prefs.reduceMotion;
    if (typeof prefs.timezone === 'string') set.preferenceTimezone = blankToNull(prefs.timezone);
    if (
      prefs.displayCurrency === 'USD' ||
      prefs.displayCurrency === 'EUR' ||
      prefs.displayCurrency === 'FAIR'
    )
      set.preferenceDisplayCurrency = prefs.displayCurrency;
  }

  if (isRecord(filtered.themePreference)) {
    const theme = filtered.themePreference;
    set.themePreferenceMode = theme.mode;
    set.themePreferenceColorPreset = theme.colorPreset;
  }

  return set;
}

/**
 * One `locations[]` entry → a `user_locations` row.
 *
 * `coordinates.lat` / `.lon` become the NAMED `latitude` / `longitude` columns.
 * The spatial `geo` point is GENERATED from that pair, so it is never written
 * and the coordinate ordering cannot be got wrong here — see
 * `db/schema/userLocations.ts`.
 *
 * Returns `null` for an entry with no usable `name`, which is the field the
 * column requires.
 */
function toLocationRow(userId: string, entry: unknown, index: number) {
  if (!isRecord(entry)) return null;
  const name = stringOrUndefined(entry.name);
  if (!name) return null;

  const address = isRecord(entry.address) ? entry.address : {};
  const coordinates = isRecord(entry.coordinates) ? entry.coordinates : {};
  const metadata = isRecord(entry.metadata) ? entry.metadata : {};
  const type: (typeof USER_LOCATION_TYPES)[number] =
    entry.type === 'home' || entry.type === 'work' || entry.type === 'school'
      ? entry.type
      : 'other';

  return {
    userId,
    // The client-supplied handle every call site addresses the row by. An entry
    // that carries none still needs one, and its position in the submitted list
    // is the only stable thing about it.
    locationKey: stringOrUndefined(entry.id) ?? `location-${index}`,
    name,
    label: blankToNull(entry.label),
    type,
    street: blankToNull(address.street),
    streetNumber: blankToNull(address.streetNumber),
    streetDetails: blankToNull(address.streetDetails),
    postalCode: blankToNull(address.postalCode),
    city: blankToNull(address.city),
    state: blankToNull(address.state),
    country: blankToNull(address.country),
    formattedAddress: blankToNull(address.formattedAddress),
    latitude: typeof coordinates.lat === 'number' ? coordinates.lat : null,
    longitude: typeof coordinates.lon === 'number' ? coordinates.lon : null,
    placeId: blankToNull(metadata.placeId),
    osmId: blankToNull(metadata.osmId),
    osmType: blankToNull(metadata.osmType),
    countryCode: blankToNull(metadata.countryCode),
    timezone: blankToNull(metadata.timezone),
  };
}

/** Re-exported so consumers can name the row shape a link-metadata write takes. */
export type { LinkMetadataDto };

// Export singleton instance
export const userService = new UserService();
export default userService;
