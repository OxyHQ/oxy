/**
 * The PUBLIC user row — what a list of other people's profiles is allowed to be.
 *
 * SINGLE source of truth for every endpoint that returns other users
 * (followers, following, mutuals, people search, profile lookup). Those lists
 * render the same row everywhere in the ecosystem — avatar, display name,
 * handle, bio, verified badge, federated/remote-instance badge — so they all
 * need the same column set, and a hand-written selection per query is exactly
 * how they drifted apart before: the follower / following / mutual queries
 * silently omitted `bio`, `verified` and `federation`, so the API emitted
 * `bio: undefined` on every row while the serializer and the wire contract
 * (`userResponseSchema`) both carried the field.
 *
 * ## Three things, and the middle one is the whole point
 *
 * 1. {@link publicUserColumns} — the drizzle SELECTION. Inclusion-only: every
 *    unlisted column (`email`, `phone`, the
 *    contact hashes, `refresh_token`, the private half of the privacy settings)
 *    is absent because it was never named, rather than because someone
 *    remembered to exclude it.
 * 2. {@link toPublicUserView} — the flat row → response-shaped VIEW. The
 *    schema stores `name_first` / `federation_domain` /
 *    `privacy_fediverse_sharing` as flat columns (see
 *    `db/schema/CONVENTIONS.md`), while the WIRE contract nests them as
 *    `name.first` / `federation.domain` / `privacySettings.fediverseSharing`.
 *    The nesting is the API's shape, not the storage's, so it belongs at the read
 *    boundary — and putting it here means every serializer downstream consumes
 *    one shape and cannot re-derive it differently.
 * 3. {@link publicUserFollowCounts} — the follower/following totals. `_count`
 *    is a correlated `count(*)` served by
 *    `user_follows_followed_id_created_at_id_idx` and the follower/followed
 *    unique index, so it is a MEASUREMENT and can never drift from the edges.
 * 4. {@link publicUserReputationTotal} — the public reputation total, for the
 *    single-profile reads only.
 *
 * `public_key` is deliberately NOT selected. The DTO `id` is always the stable
 * account id, and the social graph these lists feed (follow edges, the viewer
 * graph id lists, client-side follow-state maps) is keyed by that same id — a
 * public row needs no key material.
 */

import { identityDomainOfHost } from '../config/federationBridgePolicy';
import { sql, type SQL } from 'drizzle-orm';
import {
  deriveTrustScore,
  type AccountCategoryId,
  type AccountKind,
  type AvatarCharacter,
} from '@oxy.so/contracts';
import { qualified } from '@oxy.so/db';
import { reputationBalances } from '../db/schema/reputationBalances';
import { userFollows } from '../db/schema/userFollows';
import { hydrateProfileLinks, type ProfileLinkRow } from '../services/profileLinks.service';
import { userLinkMetadata } from '../db/schema/userLinkMetadata';
import { users } from '../db/schema/users';
import type { NameParts } from './displayName';

/**
 * One profile link's unfurled metadata, as it appears on the wire.
 *
 * It is a child table, aggregated back into an ordered array by {@link publicUserColumns} so a
 * list of N profiles still costs ONE query.
 */
export interface LinkMetadataDto {
  url: string;
  title: string;
  description: string;
  image?: string | null;
  /** Clarity's favicon for the link's host; absent when Clarity has none. */
  faviconUrl?: string | null;
}

/**
 * A public profile in the shape the API returns it — the input every user-DTO
 * serializer reads.
 *
 * Deliberately NOT the flat table row: `name`, `federation` and
 * `privacySettings` are nested on the wire, so nesting them once here keeps the
 * serializers free of column-name knowledge and makes a response-parity test a
 * pure function of this type.
 */
export interface PublicUserView {
  _id: string;
  username?: string;
  name?: NameParts;
  avatar?: string;
  color?: string;
  bio?: string;
  /** The account's pronouns, from the closed list; a non-person account has `unspecified`. */
  pronouns?: string;
  description?: string;
  links?: string[];
  linksMetadata?: LinkMetadataDto[];
  verified?: boolean;
  type?: string;
  /**
   * Account-graph classification. PUBLIC on purpose and on every profile row:
   * whether an account is a person or a channel is what a consumer rendering
   * authored content decides on, and it is observable anyway (a channel's AP
   * actor is a `Service`). Orthogonal to `type` — both are carried.
   */
  kind?: AccountKind;
  /** Stored character; the shared serializer validates it and emits it only for bots. */
  character?: AvatarCharacter | null;
  /**
   * What the account is about — ORDERED, primary first. PUBLIC and on every
   * profile row, because the profile screen renders it: a channel's or an
   * organization's categories are the first thing a visitor reads off the
   * header. Ids only; the reader's own locale supplies the label.
   */
  accountCategories?: AccountCategoryId[];
  federation?: { actorUri?: string; domain?: string };
  /** Only the two leaves a public row may carry — see the module header. */
  privacySettings?: { fediverseSharing?: boolean; isPrivateAccount?: boolean };
  accountStatus?: string;
  reputationTier?: string;
  /** 0–4, from reputation alone; see `deriveTrustLevel`. */
  trustLevel?: number;
  /** 0–100, from reputation alone; see `deriveTrustScore`. */
  trustScore?: number;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * The ordered link-metadata array for the user of the row being selected.
 *
 * A correlated aggregate rather than a second round trip: a page of 50 profiles
 * costs one query either way, and a second query would have to be re-attached
 * by id at every call site — the shape that drifts.
 *
 * Every identifier is INTERPOLATED as a drizzle column/table so the SQL names
 * come from the casing setting rather than being spelled out here (see the trap
 * in `db/schema/CONVENTIONS.md`).
 */
const linksMetadataAggregate: SQL<ProfileLinkRow[]> = sql`coalesce((
  select json_agg(
    json_build_object(
      'position', ${qualified(userLinkMetadata.position)},
      'clarityDocumentId', ${qualified(userLinkMetadata.clarityDocumentId)},
      'title', ${qualified(userLinkMetadata.title)},
      'url', ${qualified(userLinkMetadata.url)},
      'description', ${qualified(userLinkMetadata.description)},
      'image', ${qualified(userLinkMetadata.image)}
    )
    order by ${qualified(userLinkMetadata.position)}
  )
  from ${userLinkMetadata}
  where ${qualified(userLinkMetadata.userId)} = ${qualified(users.id)}
), '[]'::json)`;

/**
 * The `users` columns an account's name is stored in. EVERY reader of a public
 * name selects all three and maps them with `accountNameParts`
 * (`utils/displayName.ts`): a non-personal account's title lives in
 * `name_display` alone, so a select of `name_first`/`name_last` renders it as
 * its handle.
 */
export const accountNameColumns = {
  nameFirst: users.nameFirst,
  nameLast: users.nameLast,
  nameDisplay: users.nameDisplay,
} as const;

/**
 * The account's public reputation total, the same figure
 * `GET /reputation/:userId/balance` serves a caller who is not the subject.
 *
 * Read from the `reputation_balances` snapshot (unique on `user_id`). Every
 * award and reversal recalculates that snapshot, so an account without a row
 * has no ledger entries and its total is exactly 0.
 */
export const publicUserReputationTotal = {
  reputationTotal: sql<number>`coalesce((select ${qualified(reputationBalances.total)} from ${reputationBalances} where ${qualified(reputationBalances.userId)} = ${qualified(users.id)}), 0)::int`,
} as const;

/**
 * Every column a client may see on SOMEONE ELSE's profile.
 *
 * `account_status` and `privacy_is_private_account` are GATE columns: route
 * handlers read them to decide discoverability (`isPublicGraphTarget`).
 * {@link toPublicUserView} carries them, and the serializers never emit them.
 *
 * `reputation_tier` is the one exception, and only since consuming apps began
 * ranking accounts by standing: it is BOTH a gate column here and a public field
 * that `UserService.formatUserResponse` emits. What keeps that safe is the gate
 * itself — `discoverableUserPredicate()` drops `restricted` rows before any list
 * read reaches the serializer, so the punitive tier is never the one published.
 */
export const publicUserColumns = {
  id: users.id,
  username: users.username,
  ...accountNameColumns,
  kind: users.kind,
  accountCategories: users.accountCategories,
  character: users.character,
  avatar: users.avatar,
  color: users.color,
  bio: users.bio,
  pronouns: users.pronouns,
  description: users.description,
  linksMetadata: linksMetadataAggregate,
  verified: users.verified,
  type: users.type,
  federationActorUri: users.federationActorUri,
  federationDomain: users.federationDomain,
  privacyFediverseSharing: users.privacyFediverseSharing,
  privacyIsPrivateAccount: users.privacyIsPrivateAccount,
  accountStatus: users.accountStatus,
  reputationTier: users.reputationTier,
  trustLevel: users.trustLevel,
  // Input of `trustScore` only: `toPublicUserView` turns it into the score and
  // never copies the total onto the view.
  ...publicUserReputationTotal,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
} as const;

/** The row {@link publicUserColumns} yields. */
export interface PublicUserRow {
  id: string;
  username: string | null;
  nameFirst: string | null;
  nameLast: string | null;
  nameDisplay: string | null;
  kind: AccountKind;
  accountCategories: AccountCategoryId[];
  character: AvatarCharacter | null;
  avatar: string | null;
  color: string;
  bio: string | null;
  pronouns: string;
  description: string | null;
  /** Absent when the read did not ask for links (see `include`). */
  linksMetadata?: ProfileLinkRow[];
  verified: boolean;
  type: string;
  federationActorUri: string | null;
  federationDomain: string | null;
  privacyFediverseSharing: boolean;
  privacyIsPrivateAccount: boolean;
  accountStatus: string;
  reputationTier: string;
  trustLevel: number;
  /** Absent on a read that did not select it; the view then has no `trustScore`. */
  reputationTotal?: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Follower/following totals for the user of the row being selected.
 *
 * Spread into a selection alongside {@link publicUserColumns} by any surface
 * that emits `_count`. `::int` because `count(*)` is `bigint`, which postgres.js
 * hands back as a STRING — a silent `"42"` on the wire where the contract
 * promises a number.
 */
/**
 * {@link publicUserColumns} minus the profile-links aggregate: a read that does
 * not ask for links must not pay its correlated subquery on every row.
 */
export const publicUserColumnsWithoutLinks = (() => {
  const { linksMetadata: _links, ...columns } = publicUserColumns;
  return columns;
})();

export const publicUserFollowCounts = {
  followersCount: sql<number>`(select count(*)::int from ${userFollows} where ${qualified(userFollows.followedId)} = ${qualified(users.id)})`,
  followingCount: sql<number>`(select count(*)::int from ${userFollows} where ${qualified(userFollows.followerId)} = ${qualified(users.id)})`,
} as const;

/** A `null` column becomes an ABSENT property — `undefined`, never `null`. */
function optional<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

/**
 * Flat row → the response-shaped view every serializer reads.
 *
 * The three re-nestings (`name`, `federation`, `privacySettings`) are the whole
 * job. `federation` is emitted only for a row that actually has federation
 * data: the subdocument is absent on a local account and `formatUserResponse`
 * tests it for truthiness.
 */
export async function toPublicUserView(
  row: PublicUserRow,
  options: { links?: boolean } = {},
): Promise<PublicUserView> {
  const wantLinks = options.links !== false;
  const linksMetadata = wantLinks ? await hydrateProfileLinks(row.linksMetadata ?? []) : undefined;
  const federation =
    row.federationActorUri !== null || row.federationDomain !== null
      ? {
          actorUri: optional(row.federationActorUri),
          domain: identityDomainOfHost(row.federationDomain) ?? optional(row.federationDomain),
        }
      : undefined;

  return {
    _id: row.id,
    username: optional(row.username),
    name: {
      first: optional(row.nameFirst),
      last: optional(row.nameLast),
      displayName: optional(row.nameDisplay),
    },
    kind: row.kind,
    character: row.character,
    // Passed through UNTOUCHED. Not sorted, not de-duplicated, not filtered —
    // index 0 is the primary category, so a rewrite here would silently change
    // which one a profile leads with. Empty stays empty; the serializer decides
    // whether an empty list reaches the wire.
    accountCategories: row.accountCategories,
    avatar: optional(row.avatar),
    color: row.color,
    bio: optional(row.bio),
    pronouns: row.pronouns,
    description: optional(row.description),
    // Emitted only when the profile has links, as the column was before.
    links:
      linksMetadata && linksMetadata.length > 0 ? linksMetadata.map((link) => link.url) : undefined,
    linksMetadata,
    verified: row.verified,
    type: row.type,
    federation,
    privacySettings: {
      fediverseSharing: row.privacyFediverseSharing,
      isPrivateAccount: row.privacyIsPrivateAccount,
    },
    accountStatus: row.accountStatus,
    reputationTier: row.reputationTier,
    trustLevel: row.trustLevel,
    trustScore:
      row.reputationTotal === undefined
        ? undefined
        : deriveTrustScore(row.reputationTotal, row.reputationTier === 'restricted'),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
