/**
 * What a profile write announces (OxyHQ/oxy#2602, section 7).
 *
 * Two audiences, deliberately different:
 *
 * 1. EVERY backend, on the shared Redis channel (`OXY_USER_INVALIDATION_CHANNEL`):
 *    "this user's profile changed; these presentation fields", with NO application
 *    id — the channel is readable by every service in the ecosystem, and naming the
 *    application whose override changed would tell each of them which products a
 *    person uses. A subscriber just drops its cached copy and re-reads.
 * 2. ONE application, in a signed `profile.updated` account event addressed to it
 *    alone (`account_event_deliveries`, delivered to its `webhook_url` and served on
 *    its own pull feed): the fields whose EFFECTIVE value changed for IT. A row of
 *    that event never names another application or its values.
 *
 * Both are best-effort after the write has committed: a failed announcement never
 * fails or rolls back a profile edit (consumers' caches still expire on their own
 * TTL, and the pull feed is the safety net).
 *
 * ## Deliberate deviation from the spec text
 *
 * Section 7 of the design says the broadcast "names the application". It does not:
 * the channel is the shared firehose every backend subscribes to, so an application
 * id on it would tell each subscriber which products a person uses (privacy rule 3,
 * no public surface may link a person's app profiles). The broadcast carries
 * `userId`, `reason` and `fields` only; the one application that must react learns
 * it from its own `profile.updated` event, which is signed for it alone.
 *
 * ## Opt-in: only applications with `profile:events` receive an event
 *
 * An event row and a delivery row are recorded only for an application whose
 * `capabilities` contain {@link PROFILE_EVENTS_APPLICATION_CAPABILITY}. Without it
 * nothing is recorded (the Redis broadcast still goes out): an application that
 * has not declared it understands `profile.updated` (its webhook would throw on an
 * unknown event and dead-letter) is never sent one, and a busy first-party app is
 * never fed an event per registered user until it asks.
 *
 * ## Nothing changed, nothing announced
 *
 * An empty `fields` (the write left every effective value as it was) announces
 * nothing, neither a broadcast nor an event: no consumer has anything to refresh.
 */

import type { AppProfileField } from '@oxy.so/contracts';
import { and, arrayContains, eq, or, sql } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { applicationAccountRegistrations } from '../db/schema/applicationAccountRegistrations';
import { applications } from '../db/schema/applications';
import { appProfileSurfaces } from '../db/schema/appProfileSurfaces';
import { appProfiles } from '../db/schema/appProfiles';
import { logBackgroundFailure } from '../utils/databaseReadOnly';
import { PROFILE_EVENTS_APPLICATION_CAPABILITY } from '../utils/applicationCapabilities';
import userCache from '../utils/userCache';

/**
 * The `applications.capabilities` entry an application carries to RECEIVE
 * `profile.updated` events. Opt-in per application, staff-controlled (the
 * application seed registry): an application whose webhook handler predates the
 * event is never recorded one, so it cannot fail, retry and dead-letter on it.
 */
export { PROFILE_EVENTS_APPLICATION_CAPABILITY };
import { recordProfileUpdatedEvents, type ProfileUpdatedTarget } from './accountEvents.service';
import {
  appProfileOverrides,
  surfaceSupport,
  type ProfileOverride,
  type ProfileSurface,
} from './profileResolution.service';

/** The surface column that says an application shows `field`. */
const SURFACE_SUPPORT_COLUMN = {
  displayName: appProfileSurfaces.supportsDisplayName,
  avatar: appProfileSurfaces.supportsAvatar,
  bio: appProfileSurfaces.supportsBio,
  links: appProfileSurfaces.supportsLinks,
} as const;

/** Broadcast the generic invalidation for `userId`. Never throws: the write is already committed. */
function broadcastProfileChange(userId: string, fields: readonly AppProfileField[]): void {
  try {
    userCache.invalidate(userId, 'profile', fields);
  } catch (error) {
    logBackgroundFailure('[AppProfileEvents] Invalidation broadcast failed', error, { userId });
  }
}

/**
 * The account's per-application OVERRIDE for `applicationId` changed (an owner
 * `PATCH`/`DELETE`, or the application's own `PATCH`). Broadcasts the generic
 * invalidation and records a `profile.updated` event for `applicationId` only.
 * `fields`: the fields whose EFFECTIVE value for that application changed.
 */
export async function announceAppProfileOverrideChange(input: {
  userId: string;
  applicationId: string;
  fields: readonly AppProfileField[];
}): Promise<void> {
  const fields = [...new Set(input.fields)];
  if (fields.length === 0) return;
  broadcastProfileChange(input.userId, fields);
  try {
    // An application that is not active, or has not opted in with `profile:events`, is told nothing; the check also keeps the
    // delivery row from naming an application that no longer exists.
    const [target] = await getDb()
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.id, input.applicationId),
          eq(applications.status, 'active'),
          arrayContains(applications.capabilities, [PROFILE_EVENTS_APPLICATION_CAPABILITY]),
        ),
      )
      .limit(1);
    if (!target) return;
    await recordProfileUpdatedEvents(getDb(), {
      userId: input.userId,
      targets: [{ applicationId: target.id, fields }],
    });
  } catch (error) {
    logBackgroundFailure('[AppProfileEvents] Recording profile.updated failed', error, {
      userId: input.userId,
      applicationId: input.applicationId,
    });
  }
}

/**
 * The account's Oxy DEFAULT profile changed (`PUT /users/me`). Broadcasts the
 * generic invalidation and records a `profile.updated` event for every application
 * that (a) has the `profile:events` capability and a profile surface supporting one of `fields`, (b) shows that field's
 * Oxy default (no applied override of it), and (c) already knows the account (it has
 * an override row, or the account is registered as its user) — an application is
 * never told about a person who never used it.
 * `fields`: the presentation fields the write may have changed.
 *
 * Each application's event lists only the fields that affect IT: a field it does not
 * support, or shows from its own override, is not named. One read finds every
 * candidate application; the events are then written in one transaction.
 */
export async function announceDefaultProfileChange(input: {
  userId: string;
  fields: readonly AppProfileField[];
}): Promise<void> {
  const fields = [...new Set(input.fields)];
  if (fields.length === 0) return;
  broadcastProfileChange(input.userId, fields);
  try {
    const supportsAny = or(...fields.map((field) => eq(SURFACE_SUPPORT_COLUMN[field], true)));
    const rows = await getDb()
      .select({
        applicationId: appProfileSurfaces.applicationId,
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
      .innerJoin(
        applications,
        and(
          eq(applications.id, appProfileSurfaces.applicationId),
          eq(applications.status, 'active'),
          arrayContains(applications.capabilities, [PROFILE_EVENTS_APPLICATION_CAPABILITY]),
        ),
      )
      .leftJoin(
        appProfiles,
        and(
          eq(appProfiles.applicationId, appProfileSurfaces.applicationId),
          eq(appProfiles.userId, input.userId),
        ),
      )
      .where(
        and(
          supportsAny,
          sql`(
            ${appProfiles.userId} is not null
            or exists (
              select 1 from ${applicationAccountRegistrations}
              where ${applicationAccountRegistrations.applicationId} = ${appProfileSurfaces.applicationId}
                and ${applicationAccountRegistrations.userId} = ${input.userId}
            )
          )`,
        ),
      );

    const targets: ProfileUpdatedTarget[] = [];
    for (const row of rows) {
      const surface: ProfileSurface = {
        supportsDisplayName: row.supportsDisplayName,
        supportsAvatar: row.supportsAvatar,
        supportsBio: row.supportsBio,
        supportsLinks: row.supportsLinks,
        bioMaxLength: row.bioMaxLength,
        linksMax: row.linksMax,
      };
      const override: ProfileOverride | null =
        row.overrideUserId === null || row.version === null
          ? null
          : {
              displayName: row.displayName,
              avatar: row.avatar,
              bio: row.bio,
              links: row.links,
              displayNameSource: row.displayNameSource ?? 'oxy',
              avatarSource: row.avatarSource ?? 'oxy',
              bioSource: row.bioSource ?? 'oxy',
              linksSource: row.linksSource ?? 'oxy',
              version: row.version,
            };
      const support = surfaceSupport(surface);
      const applied = appProfileOverrides(override, surface);
      const affected = fields.filter((field) => support[field] && applied[field] === undefined);
      if (affected.length > 0) targets.push({ applicationId: row.applicationId, fields: affected });
    }
    await recordProfileUpdatedEvents(getDb(), { userId: input.userId, targets });
  } catch (error) {
    logBackgroundFailure('[AppProfileEvents] Recording profile.updated failed', error, {
      userId: input.userId,
    });
  }
}
