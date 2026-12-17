/**
 * Reading and writing per-application profile overrides (OxyHQ/oxy#2602).
 *
 * Three callers, ONE set of write rules:
 *
 * - the account holder (`ownerPatch`, `ownerReset`, `listOwnerProfiles`): sees every
 *   application that has a profile surface, and is the only reader that does;
 * - an application acting for a person (`appPatch`, `readAppProfile`): sees and edits
 *   ITS OWN override only. The application id is always the verified credential's,
 *   never a request value, so nothing here can name another application's row.
 *
 * What resolves to what is NOT decided here: `profileResolution.service.ts` is the
 * one resolver, and every value this module returns went through it.
 *
 * ## The write rules, in the order they apply
 *
 * 1. The application has a profile surface that supports at least one field, else
 *    `404 APP_PROFILE_NOT_FOUND` (the same answer as an unknown account).
 * 2. A field the surface does not support is refused with `400
 *    FIELD_NOT_SUPPORTED_FOR_APP`, even for `{ source: 'oxy' }`.
 * 3. A scoped caller (a third party's token) must hold `profile:<field>:write` for
 *    EVERY field the body names, else `403 APP_PROFILE_SCOPE_REQUIRED`. An unscoped
 *    caller (the account holder, Oxy's own workload) may write every supported field.
 * 4. Values are normalised and bounded; the avatar must be a live file the person owns.
 * 5. One transaction takes the row's lock, checks `If-Match`, writes, bumps `version`
 *    and keeps the avatar file referenced. A stale `If-Match` is `409
 *    APP_PROFILE_VERSION_CONFLICT`.
 * 6. After the commit, the fields whose EFFECTIVE value changed for that application
 *    are announced, best-effort: a failed announcement never fails the write.
 *
 * ## Avatar references
 *
 * A per-application avatar is a use of the person's file by Oxy Accounts, like the
 * default avatar (`profileMediaReferences.service.ts`), but under its OWN entity type
 * and entity id (`app_profile_avatar`, `<userId>:<applicationId>`). The default
 * avatar's reconciliation (`entity_type = 'avatar'`, `entity_id = <userId>`) therefore
 * never sees or removes it, and the two never collide even for one file.
 */

import { normalizeInlineText } from '@oxy.so/core';
import {
  APP_PROFILE_DISPLAY_NAME_MAX_LENGTH,
  APP_PROFILE_ERROR_CODES,
  APP_PROFILE_FIELDS,
  type AppProfileField,
  type AppProfilePatch,
  type AppProfileSources,
  type AppProfileValues,
  type OwnerAppProfile,
  type OwnerAppProfileList,
  type ResolvedAppProfile,
} from '@oxy.so/contracts';
import { and, asc, eq, or, sql } from '@oxy.so/db/drizzle';
import { getDb, type Transaction } from '../config/postgres';
import { appProfileSurfaces } from '../db/schema/appProfileSurfaces';
import {
  appProfiles,
  type AppProfileRow,
  type AppProfileStoredLink,
} from '../db/schema/appProfiles';
import { applications } from '../db/schema/applications';
import { fileReferences } from '../db/schema/fileReferences';
import { files } from '../db/schema/files';
import { PROFILE_FIELD_WRITE_SCOPES } from '../utils/applicationScopes';
import { ApiError, BadRequestError } from '../utils/error';
import { logger } from '../utils/logger';
import { sanitizePlainText } from '../utils/sanitize';
import { assetService } from './assetServiceSingleton';
import { announceAppProfileOverrideChange } from './appProfileEvents.service';
import { assertLinkUrl } from './clarityLinkDocuments.service';
import { addFileReferences, deleteFileReferencesByIds } from './fileRepository';
import { cleanTitle } from './profileLinks.service';
import { resolveProfileMediaApplicationId } from './profileMediaReferences.service';
import {
  changedEffectiveFields,
  loadOxyDefaults,
  loadResolvedProfile,
  nonBlank,
  resolveProfile,
  surfaceSupport,
  type OxyDefaults,
  type ProfileOverride,
  type ProfileSurface,
} from './profileResolution.service';

/** The entity type of a per-application avatar reference (not the default avatar's `avatar`). */
export const APP_PROFILE_AVATAR_ENTITY_TYPE = 'app_profile_avatar';

/** The entity id of a per-application avatar reference: one person, one application. */
export function appProfileAvatarEntityId(userId: string, applicationId: string): string {
  return `${userId}:${applicationId}`;
}

/**
 * A refusal with one of the stable machine codes of `APP_PROFILE_ERROR_CODES`. The
 * body carries it as `error` (like every API error) and as `code`.
 */
export class AppProfileError extends ApiError {
  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(statusCode, message, code, details);
    this.name = 'AppProfileError';
  }

  toJSON() {
    return {
      error: this.code,
      code: this.code,
      message: this.message,
      ...(this.details && { details: this.details }),
    };
  }
}

/**
 * The ONE "not found" of this feature: an application without a surface, an account
 * that does not exist or is not the caller's, and an application that is not
 * registered all answer exactly this, in status and body.
 */
export function appProfileNotFound(): AppProfileError {
  return new AppProfileError(404, APP_PROFILE_ERROR_CODES.notFound, 'Profile not found');
}

/** The application a write or a read is about, with its surface. */
interface SurfaceContext {
  applicationId: string;
  name: string;
  icon: string | null;
  surface: ProfileSurface;
}

const surfaceColumns = {
  supportsDisplayName: appProfileSurfaces.supportsDisplayName,
  supportsAvatar: appProfileSurfaces.supportsAvatar,
  supportsBio: appProfileSurfaces.supportsBio,
  supportsLinks: appProfileSurfaces.supportsLinks,
  bioMaxLength: appProfileSurfaces.bioMaxLength,
  linksMax: appProfileSurfaces.linksMax,
} as const;

function supportsAnything(surface: ProfileSurface): boolean {
  return (
    surface.supportsDisplayName ||
    surface.supportsAvatar ||
    surface.supportsBio ||
    surface.supportsLinks
  );
}

/**
 * The surface of ONE active application, or `null` when it has none that supports a
 * field. The application is an input the CALLER verified (the credential's id, or the
 * owner's route parameter, which only ever selects a surface the owner may see).
 */
async function loadSurfaceContext(applicationId: string): Promise<SurfaceContext | null> {
  const [row] = await getDb()
    .select({ name: applications.name, icon: applications.icon, ...surfaceColumns })
    .from(appProfileSurfaces)
    .innerJoin(
      applications,
      and(eq(applications.id, appProfileSurfaces.applicationId), eq(applications.status, 'active')),
    )
    .where(eq(appProfileSurfaces.applicationId, applicationId))
    .limit(1);
  if (!row) return null;
  const { name, icon, ...surface } = row;
  if (!supportsAnything(surface)) return null;
  return { applicationId, name, icon, surface };
}

/** The stored links of a row that the surface lets it show, as the wire's `{ url, title }`. */
function storedLinks(links: AppProfileStoredLink[] | null | undefined): AppProfileValues['links'] {
  if (!Array.isArray(links)) return [];
  return links
    .filter((link) => link && typeof link === 'object' && nonBlank(link.url))
    .map((link) => ({ url: link.url, title: typeof link.title === 'string' ? link.title : '' }));
}

function emptyValues(): AppProfileValues {
  return { displayName: null, avatar: null, bio: null, links: [] };
}

/** One application as the account holder sees it. */
function toOwnerProfile(
  context: SurfaceContext,
  defaults: AppProfileValues,
  row: AppProfileRow | null,
): OwnerAppProfile {
  const override: ProfileOverride | null = row;
  const resolved = resolveProfile(defaults, override, context.surface);
  const support = resolved.supports;
  const stored = emptyValues();
  const source: AppProfileSources = {
    displayName: 'oxy',
    avatar: 'oxy',
    bio: 'oxy',
    links: 'oxy',
  };
  if (row) {
    if (support.displayName) {
      stored.displayName = row.displayName;
      source.displayName = row.displayNameSource;
    }
    if (support.avatar) {
      stored.avatar = row.avatar;
      source.avatar = row.avatarSource;
    }
    if (support.bio) {
      stored.bio = row.bio;
      source.bio = row.bioSource;
    }
    if (support.links) {
      stored.links = storedLinks(row.links);
      source.links = row.linksSource;
    }
  }
  return {
    appId: context.applicationId,
    name: context.name,
    icon: context.icon,
    supports: support,
    defaults,
    override: stored,
    source,
    effective: resolved.profile,
    linkToOtherProfiles: row?.linkToOtherProfiles ?? false,
    version: row?.version ?? 0,
  };
}

/**
 * Every application that has a profile surface with at least one supported field,
 * with the account's override of it. One read of the defaults and ONE query for all
 * surfaces and all of the person's rows: the cost does not grow with the number of
 * applications. Applications without a surface are not listed (they have no profile).
 */
export async function listOwnerProfiles(userId: string): Promise<OwnerAppProfileList> {
  const defaults = await loadOxyDefaults(userId);
  if (!defaults) throw appProfileNotFound();
  const rows = await getDb()
    .select({
      applicationId: appProfileSurfaces.applicationId,
      name: applications.name,
      icon: applications.icon,
      ...surfaceColumns,
      override: appProfiles,
    })
    .from(appProfileSurfaces)
    .innerJoin(
      applications,
      and(eq(applications.id, appProfileSurfaces.applicationId), eq(applications.status, 'active')),
    )
    .leftJoin(
      appProfiles,
      and(
        eq(appProfiles.applicationId, appProfileSurfaces.applicationId),
        eq(appProfiles.userId, userId),
      ),
    )
    .where(
      or(
        eq(appProfileSurfaces.supportsDisplayName, true),
        eq(appProfileSurfaces.supportsAvatar, true),
        eq(appProfileSurfaces.supportsBio, true),
        eq(appProfileSurfaces.supportsLinks, true),
      ),
    )
    .orderBy(asc(applications.name), asc(appProfileSurfaces.applicationId));
  return {
    profiles: rows.map((entry) => {
      const { applicationId, name, icon, override, ...surface } = entry;
      return toOwnerProfile(
        { applicationId, name, icon, surface },
        defaults.defaults,
        override?.userId ? override : null,
      );
    }),
  };
}

/** `APP_PROFILE_FIELDS` the patch names, in the contract's order. */
function patchedFields(patch: AppProfilePatch): AppProfileField[] {
  return APP_PROFILE_FIELDS.filter((field) => patch[field] !== undefined);
}

/** Rule 2: no field the application's surface does not support. */
function assertFieldsSupported(
  patch: AppProfilePatch,
  surface: ProfileSurface,
  applicationName?: string,
): void {
  const support = surfaceSupport(surface);
  const unsupported = patchedFields(patch).filter((field) => !support[field]);
  if (unsupported.length === 0) return;
  throw new AppProfileError(
    400,
    APP_PROFILE_ERROR_CODES.fieldNotSupported,
    `${applicationName ?? 'This application'} does not support: ${unsupported.join(', ')}`,
    { fields: unsupported },
  );
}

/**
 * Rule 3: a scoped caller holds `profile:<field>:write` for every field named.
 * `null` scopes is an unscoped caller (the account holder, or Oxy's own workload,
 * which never holds OAuth scopes).
 */
function assertScopesHeld(patch: AppProfilePatch, scopes: readonly string[] | null): void {
  if (scopes === null) return;
  const missing = patchedFields(patch)
    .map((field) => PROFILE_FIELD_WRITE_SCOPES[field])
    .filter((scope) => !scopes.includes(scope));
  if (missing.length === 0) return;
  throw new AppProfileError(
    403,
    APP_PROFILE_ERROR_CODES.insufficientScope,
    `Missing required scope: ${missing.join(', ')}`,
    { scope: missing[0], scopes: missing },
  );
}

/** A control character no profile text may carry (a line break or tab is not one for a bio). */
function hasControlCharacter(value: string, allowLineBreaks: boolean): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (allowLineBreaks && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function invalid(field: AppProfileField, message: string): BadRequestError {
  return new BadRequestError(message, { field });
}

function normalizeDisplayName(value: string | null): string | null {
  if (value === null) return null;
  const name = normalizeInlineText(sanitizePlainText(value));
  if (name.length === 0) return null;
  if (hasControlCharacter(name, false)) throw invalid('displayName', 'Invalid display name');
  if (codePointLength(name) > APP_PROFILE_DISPLAY_NAME_MAX_LENGTH)
    throw invalid(
      'displayName',
      `A display name has at most ${APP_PROFILE_DISPLAY_NAME_MAX_LENGTH} characters`,
    );
  return name;
}

function normalizeBio(value: string | null, maxLength: number): string | null {
  if (value === null) return null;
  const bio = sanitizePlainText(value);
  if (bio.trim().length === 0) return null;
  if (hasControlCharacter(bio, true)) throw invalid('bio', 'Invalid bio');
  if (codePointLength(bio) > maxLength)
    throw invalid('bio', `A bio has at most ${maxLength} characters here`);
  return bio;
}

function normalizeLinks(
  value: ReadonlyArray<{ url: string; title?: string }> | null,
  maxLinks: number,
): AppProfileStoredLink[] | null {
  if (value === null || value.length === 0) return null;
  const seen = new Set<string>();
  const links: AppProfileStoredLink[] = [];
  for (const entry of value) {
    const url = entry.url.trim();
    try {
      assertLinkUrl(url);
    } catch (error) {
      if (error instanceof BadRequestError) throw invalid('links', error.message);
      throw error;
    }
    const parsed = new URL(url);
    if (parsed.username || parsed.password)
      throw invalid('links', 'A profile link cannot carry a username or password');
    if (seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    const title = cleanTitle(
      entry.title === undefined ? undefined : normalizeInlineText(entry.title),
    );
    links.push(title ? { url, title } : { url });
  }
  if (links.length > maxLinks)
    throw invalid('links', `A profile shows at most ${maxLinks} links here`);
  return links;
}

/**
 * The avatar must be the account's own, live file: a URL, another account's file, a
 * file that does not exist and a deleted or trashed one are all the same refusal, so
 * the answer never says whether a file id exists.
 */
async function assertOwnLiveFile(tx: Transaction, userId: string, fileId: string): Promise<void> {
  const [file] = await tx
    .select({ ownerUserId: files.ownerUserId, status: files.status })
    .from(files)
    .where(eq(files.id, fileId))
    .limit(1);
  if (!file || file.ownerUserId !== userId || file.status !== 'active')
    throw invalid('avatar', 'The avatar must be one of your own files');
}

/** The columns one field's write sets: its value and its source. */
type FieldWrite = Partial<
  Pick<
    typeof appProfiles.$inferInsert,
    | 'displayName'
    | 'displayNameSource'
    | 'avatar'
    | 'avatarSource'
    | 'bio'
    | 'bioSource'
    | 'links'
    | 'linksSource'
  >
>;

/** The validated, normalised write of a patch (no database access yet). */
interface PreparedWrite {
  columns: FieldWrite;
  /** The avatar file to validate against the account's files, when the write sets one. */
  avatarFileId: string | null;
}

function prepareWrite(patch: AppProfilePatch, surface: ProfileSurface): PreparedWrite {
  const support = surfaceSupport(surface);
  const columns: FieldWrite = {};
  let avatarFileId: string | null = null;

  if (patch.displayName !== undefined) {
    const change = patch.displayName;
    columns.displayNameSource = change.source;
    columns.displayName = change.source === 'app' ? normalizeDisplayName(change.value) : null;
  }
  if (patch.avatar !== undefined) {
    const change = patch.avatar;
    columns.avatarSource = change.source;
    if (change.source === 'app' && change.value !== null && change.value.trim().length > 0) {
      avatarFileId = change.value.trim();
      columns.avatar = avatarFileId;
    } else {
      columns.avatar = null;
    }
  }
  if (patch.bio !== undefined) {
    const change = patch.bio;
    columns.bioSource = change.source;
    columns.bio = change.source === 'app' ? normalizeBio(change.value, support.bioMaxLength) : null;
  }
  if (patch.links !== undefined) {
    const change = patch.links;
    columns.linksSource = change.source;
    columns.links = change.source === 'app' ? normalizeLinks(change.value, support.linksMax) : null;
  }
  return { columns, avatarFileId };
}

/**
 * Make the avatar references of ONE (person, application) say exactly what the
 * override now shows, inside `tx`: the file the row names (when it is the person's own
 * live file) is referenced, any other file this key referenced is not. Removing a
 * reference never trashes a file; it only stops being in use.
 */
async function syncAppProfileAvatarReference(
  tx: Transaction,
  input: {
    userId: string;
    applicationId: string;
    referenceApplicationId: string;
    avatarFileId: string | null;
  },
): Promise<void> {
  const entityId = appProfileAvatarEntityId(input.userId, input.applicationId);
  const held = await tx
    .select({ id: fileReferences.id, fileId: fileReferences.fileId })
    .from(fileReferences)
    .where(
      and(
        eq(fileReferences.applicationId, input.referenceApplicationId),
        eq(fileReferences.entityType, APP_PROFILE_AVATAR_ENTITY_TYPE),
        eq(fileReferences.entityId, entityId),
      ),
    );
  const stale = held.filter((reference) => reference.fileId !== input.avatarFileId);
  await deleteFileReferencesByIds(
    stale.map((reference) => reference.id),
    tx,
  );
  if (input.avatarFileId && !held.some((reference) => reference.fileId === input.avatarFileId)) {
    await addFileReferences(
      [
        {
          fileId: input.avatarFileId,
          applicationId: input.referenceApplicationId,
          entityType: APP_PROFILE_AVATAR_ENTITY_TYPE,
          entityId,
          createdByUserId: input.userId,
        },
      ],
      tx,
    );
  }
}

/** The avatar file a row currently shows, for its reference. */
function rowAvatarFile(row: AppProfileRow | null): string | null {
  return row && row.avatarSource === 'app' && nonBlank(row.avatar) ? row.avatar.trim() : null;
}

function versionConflict(current: number): AppProfileError {
  return new AppProfileError(
    409,
    APP_PROFILE_ERROR_CODES.versionConflict,
    'The profile changed since you read it; read it again and retry',
    { version: current },
  );
}

/** What one committed write changed, for the announcement and the response. */
interface CommittedWrite {
  before: AppProfileRow | null;
  after: AppProfileRow;
}

/**
 * The transactional core: lock (or create) the row, check `If-Match`, write, bump the
 * version, keep the avatar referenced. `ifMatch` is the version the caller read (`0`:
 * "no row yet"); omitted means "last write wins".
 */
async function commitWrite(input: {
  userId: string;
  applicationId: string;
  prepared: PreparedWrite;
  linkToOtherProfiles?: boolean;
  ifMatch?: number;
}): Promise<CommittedWrite> {
  const { userId, applicationId, prepared } = input;
  // Resolved before the transaction (it is a read of the registry); a missing Oxy
  // Accounts application only skips the reference, as the default avatar's write does.
  const touchesAvatar = prepared.columns.avatarSource !== undefined;
  const referenceApplicationId = touchesAvatar ? await resolveProfileMediaApplicationId() : null;
  if (prepared.avatarFileId !== null && !referenceApplicationId) {
    logger.error('App profile avatar reference skipped: Oxy Accounts names no single application', {
      userId,
    });
  }
  const changes: FieldWrite & { linkToOtherProfiles?: boolean } = {
    ...prepared.columns,
    ...(input.linkToOtherProfiles === undefined
      ? {}
      : { linkToOtherProfiles: input.linkToOtherProfiles }),
  };

  return getDb().transaction(async (tx) => {
    if (prepared.avatarFileId !== null) await assertOwnLiveFile(tx, userId, prepared.avatarFileId);
    // A concurrent first write can win the insert; the second pass then finds its row.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const [current] = await tx
        .select()
        .from(appProfiles)
        .where(and(eq(appProfiles.userId, userId), eq(appProfiles.applicationId, applicationId)))
        .for('update');
      const currentVersion = current?.version ?? 0;
      if (input.ifMatch !== undefined && input.ifMatch !== currentVersion)
        throw versionConflict(currentVersion);

      let after: AppProfileRow | undefined;
      if (current) {
        [after] = await tx
          .update(appProfiles)
          .set({ ...changes, version: sql`${appProfiles.version} + 1`, updatedAt: sql`now()` })
          .where(and(eq(appProfiles.userId, userId), eq(appProfiles.applicationId, applicationId)))
          .returning();
      } else {
        [after] = await tx
          .insert(appProfiles)
          .values({ userId, applicationId, ...changes })
          .onConflictDoNothing({ target: [appProfiles.userId, appProfiles.applicationId] })
          .returning();
      }
      if (!after) continue;
      if (touchesAvatar && referenceApplicationId) {
        await syncAppProfileAvatarReference(tx, {
          userId,
          applicationId,
          referenceApplicationId,
          avatarFileId: rowAvatarFile(after),
        });
      }
      return { before: current ?? null, after };
    }
    throw versionConflict(0);
  });
}

/** The fields whose effective value differs for the application, before and after. */
function effectiveChange(
  defaults: OxyDefaults,
  surface: ProfileSurface,
  before: AppProfileRow | null,
  after: AppProfileRow | null,
): AppProfileField[] {
  return changedEffectiveFields(
    resolveProfile(defaults.defaults, before, surface).profile,
    resolveProfile(defaults.defaults, after, surface).profile,
  );
}

/** Best-effort announcement after the commit: it never fails the write that preceded it. */
async function announce(
  userId: string,
  applicationId: string,
  fields: readonly AppProfileField[],
): Promise<void> {
  if (fields.length === 0) return;
  try {
    await announceAppProfileOverrideChange({ userId, applicationId, fields });
  } catch (error) {
    logger.warn('App profile change could not be announced', {
      userId,
      applicationId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** A promoted avatar is publicly viewable (an `<img>` carries no bearer); best-effort, owner-gated. */
async function publishAvatar(userId: string, row: AppProfileRow): Promise<void> {
  const fileId = rowAvatarFile(row);
  if (fileId) await assetService.ensureOwnedAssetPublic(fileId, userId);
}

interface WriteInput {
  userId: string;
  applicationId: string;
  patch: AppProfilePatch;
  ifMatch?: number;
  /** `null`: an unscoped caller; otherwise the scopes the token holds. */
  scopes: readonly string[] | null;
  /** Only the account holder may set `linkToOtherProfiles`. */
  allowOwnerSettings: boolean;
}

async function write(input: WriteInput): Promise<{
  context: SurfaceContext;
  defaults: OxyDefaults;
  committed: CommittedWrite;
}> {
  const [defaults, context] = await Promise.all([
    loadOxyDefaults(input.userId),
    loadSurfaceContext(input.applicationId),
  ]);
  if (!defaults || !context) throw appProfileNotFound();
  assertFieldsSupported(input.patch, context.surface, context.name);
  assertScopesHeld(input.patch, input.scopes);
  if (input.patch.linkToOtherProfiles !== undefined && !input.allowOwnerSettings)
    throw new BadRequestError('linkToOtherProfiles can only be changed by the account holder', {
      field: 'linkToOtherProfiles',
    });
  const prepared = prepareWrite(input.patch, context.surface);
  const committed = await commitWrite({
    userId: input.userId,
    applicationId: input.applicationId,
    prepared,
    linkToOtherProfiles: input.patch.linkToOtherProfiles,
    ifMatch: input.ifMatch,
  });
  await publishAvatar(input.userId, committed.after);
  await announce(
    input.userId,
    input.applicationId,
    effectiveChange(defaults, context.surface, committed.before, committed.after),
  );
  return { context, defaults, committed };
}

/** The account holder edits one application's override of their own profile. */
export async function ownerPatch(input: {
  userId: string;
  applicationId: string;
  patch: AppProfilePatch;
  ifMatch?: number;
}): Promise<OwnerAppProfile> {
  const { context, defaults, committed } = await write({
    ...input,
    scopes: null,
    allowOwnerSettings: true,
  });
  return toOwnerProfile(context, defaults.defaults, committed.after);
}

/** The account holder returns every field of one application to the Oxy default. */
export async function ownerReset(input: {
  userId: string;
  applicationId: string;
}): Promise<OwnerAppProfile> {
  const [defaults, context] = await Promise.all([
    loadOxyDefaults(input.userId),
    loadSurfaceContext(input.applicationId),
  ]);
  if (!defaults || !context) throw appProfileNotFound();
  const referenceApplicationId = await resolveProfileMediaApplicationId();
  const before = await getDb().transaction(async (tx) => {
    const [removed] = await tx
      .delete(appProfiles)
      .where(
        and(
          eq(appProfiles.userId, input.userId),
          eq(appProfiles.applicationId, input.applicationId),
        ),
      )
      .returning();
    if (referenceApplicationId) {
      await syncAppProfileAvatarReference(tx, {
        userId: input.userId,
        applicationId: input.applicationId,
        referenceApplicationId,
        avatarFileId: null,
      });
    }
    return removed ?? null;
  });
  if (before) {
    await announce(
      input.userId,
      input.applicationId,
      effectiveChange(defaults, context.surface, before, null),
    );
  }
  return toOwnerProfile(context, defaults.defaults, null);
}

/** One application edits ITS OWN override for the person it acts for. */
export async function appPatch(input: {
  userId: string;
  applicationId: string;
  patch: AppProfilePatch;
  ifMatch?: number;
  scopes: readonly string[] | null;
}): Promise<ResolvedAppProfile> {
  const { defaults, context, committed } = await write({ ...input, allowOwnerSettings: false });
  const resolved = resolveProfile(defaults.defaults, committed.after, context.surface);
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
 * The profile ONE application shows for one account. An application without a
 * surface, an unknown account and an archived one are the same `404`.
 */
export async function readAppProfile(
  userId: string,
  applicationId: string,
): Promise<ResolvedAppProfile> {
  const [resolved, context] = await Promise.all([
    loadResolvedProfile(userId, applicationId),
    loadSurfaceContext(applicationId),
  ]);
  if (!resolved || !context) throw appProfileNotFound();
  return resolved;
}

/** Test seam: the stored override row of one (person, application). */
export async function findStoredOverride(
  userId: string,
  applicationId: string,
): Promise<AppProfileRow | null> {
  const [row] = await getDb()
    .select()
    .from(appProfiles)
    .where(and(eq(appProfiles.userId, userId), eq(appProfiles.applicationId, applicationId)))
    .limit(1);
  return row ?? null;
}
