/**
 * The ONE answer to "what does this application show for this person?"
 * (OxyHQ/oxy#2602, the Accounts Center model).
 *
 * ```
 * effective(field, app) =
 *   app's surface supports `field`
 *   && the account's override for `app` has `<field>_source = 'app'`
 *   && the override's value is not blank
 *     ? that value
 *     : the Oxy default
 * ```
 *
 * It applies per field (`displayName`, `avatar`, `bio`, `links`). The legal name
 * (`name_first`/`name_last`) and the username are NOT fields: they are never
 * overridden, and nothing here reads them except to compose the DEFAULT display
 * name exactly the way every public profile has always composed it.
 *
 * Every reader — the public profile endpoint, the application route, the local
 * ActivityPub actor, the owner's Accounts → Profiles screen — calls the functions
 * in this file, so web, federation and apps cannot disagree about a bio again.
 *
 * ## Why the rule is split in three
 *
 * - {@link appProfileOverrides}: which override values APPLY. Pure; the public
 *   endpoint uses it directly so it can lay them over a profile it already built.
 * - {@link resolveProfile}: defaults + override + surface -> values, sources,
 *   support. Pure; the unit tests run the whole matrix through it.
 * - {@link loadAppProfileContext} / {@link loadOxyDefaults}: the two reads.
 *   The first is ONE primary-key lookup (surface LEFT JOIN override) and is the
 *   only query a public profile read pays for when the caller is an application.
 *
 * ## Privacy
 *
 * Every function here is scoped to ONE application id the CALLER supplies from a
 * verified credential. Nothing reads or returns another application's row, and no
 * function enumerates a person's applications. The owner-only listing lives in
 * `appProfiles.service.ts`, which is the sole reader of more than one.
 */

import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  APP_PROFILE_BIO_MAX_LENGTH,
  PROFILE_LINKS_MAX,
  appProfileAccountType,
  type AppProfileAccountType,
  type AppProfileField,
  type AppProfileFieldSource,
  type AppProfileSources,
  type AppProfileSupport,
  type AppProfileValues,
  type ResolvedAppProfile,
} from '@oxy.so/contracts';
import { getDb } from '../config/postgres';
import { appProfileSurfaces, type AppProfileSurfaceRow } from '../db/schema/appProfileSurfaces';
import { appProfiles, type AppProfileRow } from '../db/schema/appProfiles';
import { userLinkMetadata } from '../db/schema/userLinkMetadata';
import { users } from '../db/schema/users';
import { accountNameParts, composeDisplayName } from '../utils/displayName';
import { hydrateProfileLinks } from './profileLinks.service';

/** The surface columns the resolver reads. `null` surface: the application has no profile. */
export type ProfileSurface = Pick<
  AppProfileSurfaceRow,
  | 'supportsDisplayName'
  | 'supportsAvatar'
  | 'supportsBio'
  | 'supportsLinks'
  | 'bioMaxLength'
  | 'linksMax'
>;

/** The override columns the resolver reads. `null` row: every field is `'oxy'`. */
export type ProfileOverride = Pick<
  AppProfileRow,
  | 'displayName'
  | 'avatar'
  | 'bio'
  | 'links'
  | 'displayNameSource'
  | 'avatarSource'
  | 'bioSource'
  | 'linksSource'
  | 'version'
>;

export interface ResolvedProfile {
  profile: AppProfileValues;
  source: AppProfileSources;
  supports: AppProfileSupport;
  /** The override's version; `0` when the account has none here. */
  version: number;
}

/** True for a string with something other than whitespace in it. */
export function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * The account's single DEFAULT bio: `bio`, else `description`, treating blank as
 * absent. `description` is the deprecated mirror of the same text (migration 0297
 * copied it into `bio`; writes set both for one release), so this is the one rule
 * every reader shares instead of `??` here and `||` there.
 */
export function unifiedBio(row: {
  bio?: string | null;
  description?: string | null;
}): string | null {
  if (nonBlank(row.bio)) return row.bio;
  if (nonBlank(row.description)) return row.description;
  return null;
}

/** What a surface lets an application hold. No surface: nothing, at the platform bounds. */
export function surfaceSupport(surface: ProfileSurface | null): AppProfileSupport {
  return {
    displayName: surface?.supportsDisplayName === true,
    avatar: surface?.supportsAvatar === true,
    bio: surface?.supportsBio === true,
    links: surface?.supportsLinks === true,
    bioMaxLength: surface?.bioMaxLength ?? APP_PROFILE_BIO_MAX_LENGTH,
    linksMax: surface?.linksMax ?? PROFILE_LINKS_MAX,
  };
}

/** The links of an override that are usable: an object with a non-blank URL, in order, capped. */
function usableLinks(
  links: ProfileOverride['links'],
  max: number,
): Array<{ url: string; title: string }> {
  if (!Array.isArray(links)) return [];
  return links
    .filter((link) => link && typeof link === 'object' && nonBlank(link.url))
    .slice(0, max)
    .map((link) => ({
      url: link.url.trim(),
      title: typeof link.title === 'string' ? link.title : '',
    }));
}

/**
 * The override values that APPLY: a field appears only when the application's
 * surface supports it, the row says `'app'` and the stored value is not blank. An
 * unsupported or blank override is simply absent, so the caller's default stands.
 */
export function appProfileOverrides(
  override: ProfileOverride | null,
  surface: ProfileSurface | null,
): Partial<{
  displayName: string;
  avatar: string;
  bio: string;
  links: Array<{ url: string; title: string }>;
}> {
  if (!override || !surface) return {};
  const support = surfaceSupport(surface);
  const applied: ReturnType<typeof appProfileOverrides> = {};
  if (support.displayName && override.displayNameSource === 'app' && nonBlank(override.displayName))
    applied.displayName = override.displayName.trim();
  if (support.avatar && override.avatarSource === 'app' && nonBlank(override.avatar))
    applied.avatar = override.avatar.trim();
  if (support.bio && override.bioSource === 'app' && nonBlank(override.bio))
    applied.bio = override.bio.trim();
  if (support.links && override.linksSource === 'app') {
    const links = usableLinks(override.links, support.linksMax);
    if (links.length > 0) applied.links = links;
  }
  return applied;
}

/** Defaults + the application's override + its surface → the profile it shows. Pure. */
export function resolveProfile(
  defaults: AppProfileValues,
  override: ProfileOverride | null,
  surface: ProfileSurface | null,
): ResolvedProfile {
  const applied = appProfileOverrides(override, surface);
  const pick = <F extends AppProfileField>(field: F): AppProfileFieldSource =>
    applied[field] !== undefined ? 'app' : 'oxy';
  return {
    profile: {
      displayName: applied.displayName ?? defaults.displayName,
      avatar: applied.avatar ?? defaults.avatar,
      bio: applied.bio ?? defaults.bio,
      links: applied.links ?? defaults.links,
    },
    source: {
      displayName: pick('displayName'),
      avatar: pick('avatar'),
      bio: pick('bio'),
      links: pick('links'),
    },
    supports: surfaceSupport(surface),
    version: override && surface ? override.version : 0,
  };
}

/**
 * One application's surface and one account's override of it, in ONE
 * primary-key lookup. `surface` is `null` for an application with no profile
 * surface (and then `override` is `null` too: an override with no surface is
 * inert, whatever it holds).
 */
export async function loadAppProfileContext(
  userId: string,
  applicationId: string,
): Promise<{ surface: ProfileSurface | null; override: ProfileOverride | null }> {
  const [row] = await getDb()
    .select({
      supportsDisplayName: appProfileSurfaces.supportsDisplayName,
      supportsAvatar: appProfileSurfaces.supportsAvatar,
      supportsBio: appProfileSurfaces.supportsBio,
      supportsLinks: appProfileSurfaces.supportsLinks,
      bioMaxLength: appProfileSurfaces.bioMaxLength,
      linksMax: appProfileSurfaces.linksMax,
      overrideUserId: appProfiles.userId,
      displayName: appProfiles.displayName,
      avatar: appProfiles.avatar,
      bio: appProfiles.bio,
      links: appProfiles.links,
      displayNameSource: appProfiles.displayNameSource,
      avatarSource: appProfiles.avatarSource,
      bioSource: appProfiles.bioSource,
      linksSource: appProfiles.linksSource,
      version: appProfiles.version,
    })
    .from(appProfileSurfaces)
    .leftJoin(
      appProfiles,
      and(
        eq(appProfiles.applicationId, appProfileSurfaces.applicationId),
        eq(appProfiles.userId, userId),
      ),
    )
    .where(eq(appProfileSurfaces.applicationId, applicationId))
    .limit(1);
  if (!row) return { surface: null, override: null };
  const surface: ProfileSurface = {
    supportsDisplayName: row.supportsDisplayName,
    supportsAvatar: row.supportsAvatar,
    supportsBio: row.supportsBio,
    supportsLinks: row.supportsLinks,
    bioMaxLength: row.bioMaxLength,
    linksMax: row.linksMax,
  };
  if (row.overrideUserId === null || row.version === null) return { surface, override: null };
  return {
    surface,
    override: {
      displayName: row.displayName,
      avatar: row.avatar,
      bio: row.bio,
      links: row.links,
      displayNameSource: row.displayNameSource ?? 'oxy',
      avatarSource: row.avatarSource ?? 'oxy',
      bioSource: row.bioSource ?? 'oxy',
      linksSource: row.linksSource ?? 'oxy',
      version: row.version,
    },
  };
}

/**
 * The override values `applicationId` shows for each of `userIds` (`appProfileOverrides`), the ONE read every
 * public user DTO an application is answered with goes through (`showAsCallerApplication`): a profile by handle,
 * by id, in a batch by ids, in a search, a follow list or a recommendation. Two queries at most whatever the
 * number of accounts: the application's surface, then its overrides of those accounts. An application with no
 * surface, or an account with no override (or none that applies), is absent from the map: it shows the Oxy default.
 */
export async function loadAppProfileOverlays(
  userIds: readonly string[],
  applicationId: string,
): Promise<Map<string, ReturnType<typeof appProfileOverrides>>> {
  const overlays = new Map<string, ReturnType<typeof appProfileOverrides>>();
  const ids = [...new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0) return overlays;
  const db = getDb();
  const [surface] = await db
    .select({
      supportsDisplayName: appProfileSurfaces.supportsDisplayName,
      supportsAvatar: appProfileSurfaces.supportsAvatar,
      supportsBio: appProfileSurfaces.supportsBio,
      supportsLinks: appProfileSurfaces.supportsLinks,
      bioMaxLength: appProfileSurfaces.bioMaxLength,
      linksMax: appProfileSurfaces.linksMax,
    })
    .from(appProfileSurfaces)
    .where(eq(appProfileSurfaces.applicationId, applicationId))
    .limit(1);
  if (!surface) return overlays;
  const rows = await db
    .select({
      userId: appProfiles.userId,
      displayName: appProfiles.displayName,
      avatar: appProfiles.avatar,
      bio: appProfiles.bio,
      links: appProfiles.links,
      displayNameSource: appProfiles.displayNameSource,
      avatarSource: appProfiles.avatarSource,
      bioSource: appProfiles.bioSource,
      linksSource: appProfiles.linksSource,
      version: appProfiles.version,
    })
    .from(appProfiles)
    .where(and(eq(appProfiles.applicationId, applicationId), inArray(appProfiles.userId, ids)));
  for (const { userId, ...override } of rows) {
    const applied = appProfileOverrides(override, surface);
    if (Object.keys(applied).length > 0) overlays.set(userId, applied);
  }
  return overlays;
}

/** An account the resolver serves: a live, local account. Anything else is "not found". */
export interface OxyDefaults {
  userId: string;
  accountType: AppProfileAccountType;
  defaults: AppProfileValues;
}

/**
 * The Oxy DEFAULT profile of a live, local account, or `null` for an account that
 * is missing, federated or archived (an application reads exactly what the public
 * profile endpoint would show it).
 *
 * `displayName` is the existing public name field, composed exactly as every public
 * DTO composes it (`composeDisplayName`): the explicit display name, else the legal
 * name's composition, else nothing. This function adds no exposure of `name_first`
 * or `name_last` — they are inputs to that composition and are never returned as such.
 */
export async function loadOxyDefaults(userId: string): Promise<OxyDefaults | null> {
  const db = getDb();
  const [account] = await db
    .select({
      id: users.id,
      type: users.type,
      kind: users.kind,
      status: users.accountStatus,
      nameFirst: users.nameFirst,
      nameLast: users.nameLast,
      nameDisplay: users.nameDisplay,
      avatar: users.avatar,
      bio: users.bio,
      description: users.description,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (account?.type !== 'local' || account.status === 'archived') return null;
  const linkRows = await db
    .select({
      position: userLinkMetadata.position,
      clarityDocumentId: userLinkMetadata.clarityDocumentId,
      title: userLinkMetadata.title,
      url: userLinkMetadata.url,
      description: userLinkMetadata.description,
      image: userLinkMetadata.image,
    })
    .from(userLinkMetadata)
    .where(eq(userLinkMetadata.userId, userId))
    .orderBy(asc(userLinkMetadata.position));
  const links = await hydrateProfileLinks(linkRows);
  return {
    userId: account.id,
    accountType: appProfileAccountType(account.kind),
    defaults: {
      displayName: composeDisplayName({ name: accountNameParts(account) }) ?? null,
      avatar: nonBlank(account.avatar) ? account.avatar : null,
      bio: unifiedBio(account),
      links: links.map((link) => ({ url: link.url, title: link.title })),
    },
  };
}

/**
 * The profile `applicationId` shows for `userId`, with the sources and the
 * application's support — or `null` when the account is not one the application can
 * read. An application with no surface still gets the Oxy default (and
 * `supports` all false): "no profile of its own" is not "no account", and the answer
 * for a surface-less application must not differ in shape from a supported one.
 */
export async function loadResolvedProfile(
  userId: string,
  applicationId: string,
): Promise<ResolvedAppProfile | null> {
  const [defaults, context] = await Promise.all([
    loadOxyDefaults(userId),
    loadAppProfileContext(userId, applicationId),
  ]);
  if (!defaults) return null;
  const resolved = resolveProfile(defaults.defaults, context.override, context.surface);
  return {
    userId: defaults.userId,
    accountType: defaults.accountType,
    profile: resolved.profile,
    source: resolved.source,
    supports: resolved.supports,
    version: resolved.version,
  };
}

/**
 * The fields of `override` that currently differ between `before` and `after` in
 * their EFFECTIVE value for an application, used to decide what a write announces.
 * Compares resolved values, not stored ones: switching a field to `'app'` with a value
 * equal to the default changes nothing anyone sees.
 */
export function changedEffectiveFields(
  before: AppProfileValues,
  after: AppProfileValues,
): AppProfileField[] {
  const changed: AppProfileField[] = [];
  if (before.displayName !== after.displayName) changed.push('displayName');
  if (before.avatar !== after.avatar) changed.push('avatar');
  if (before.bio !== after.bio) changed.push('bio');
  if (JSON.stringify(before.links) !== JSON.stringify(after.links)) changed.push('links');
  return changed;
}
