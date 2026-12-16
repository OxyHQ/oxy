/**
 * What a profile write announces (OxyHQ/oxy#2602, section 7), against a REAL
 * Postgres: who receives a `profile.updated` event (the recipient matrix), that a
 * row and its token name only the addressed application's own fields, that the pull
 * feed keeps deletions as its default, and that an announcement never throws.
 */

import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { OxyServer } from '@oxy.so/core/server';
import { and, eq, inArray } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { serviceTokenPublicJwks } from '../../config/serviceTokenSigning';
import { accountEventDeliveries, accountEvents } from '../../db/schema/accountEvents';
import { applicationAccountRegistrations } from '../../db/schema/applicationAccountRegistrations';
import { applications } from '../../db/schema/applications';
import { appProfileSurfaces } from '../../db/schema/appProfileSurfaces';
import { appProfiles } from '../../db/schema/appProfiles';
import { users } from '../../db/schema/users';
import userCache from '../../utils/userCache';
import * as accountEventsService from '../accountEvents.service';
import {
  ACCOUNT_EVENT_FEED_SETTLE_MS,
  listAccountEventsForApplication,
  recordAccountDeletedEvent,
} from '../accountEvents.service';
import {
  PROFILE_EVENTS_APPLICATION_CAPABILITY,
  announceAppProfileOverrideChange,
  announceDefaultProfileChange,
} from '../appProfileEvents.service';

jest.setTimeout(60_000);

const signingKey = generateKeyPairSync('ed25519');
const savedEnv = { ...process.env };

beforeAll(async () => {
  process.env.SERVICE_TOKEN_SIGNING_KEY_ID = 'app-profile-events-test';
  process.env.SERVICE_TOKEN_PRIVATE_KEY = signingKey.privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();
  delete process.env.SERVICE_TOKEN_PUBLIC_JWKS;
  await connectPostgres();
});

afterAll(async () => {
  process.env = savedEnv;
  await closePostgres();
});

let invalidate: jest.SpyInstance;
beforeEach(() => {
  invalidate = jest.spyOn(userCache, 'invalidate').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

async function seedUser(prefix: string): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const [user] = await getDb()
    .insert(users)
    .values({ username: `${prefix}-${suffix}`, email: `${prefix}-${suffix}@example.test` })
    .returning({ id: users.id });
  return user.id;
}

async function seedApp(
  ownerAccountId: string,
  supports: Partial<{ displayName: boolean; avatar: boolean; bio: boolean; links: boolean }>,
  values: Partial<typeof applications.$inferInsert> = {},
): Promise<string> {
  const [app] = await getDb()
    .insert(applications)
    .values({
      name: `App ${randomUUID().slice(0, 8)}`,
      ownerAccountId,
      capabilities: [PROFILE_EVENTS_APPLICATION_CAPABILITY],
      ...values,
    })
    .returning({ id: applications.id });
  await getDb()
    .insert(appProfileSurfaces)
    .values({
      applicationId: app.id,
      supportsDisplayName: supports.displayName ?? false,
      supportsAvatar: supports.avatar ?? false,
      supportsBio: supports.bio ?? false,
      supportsLinks: supports.links ?? false,
    });
  return app.id;
}

async function eventsFor(userId: string) {
  const rows = await getDb()
    .select({
      id: accountEvents.id,
      type: accountEvents.type,
      username: accountEvents.username,
      retained: accountEvents.retained,
      fields: accountEvents.fields,
      applicationId: accountEventDeliveries.applicationId,
    })
    .from(accountEvents)
    .innerJoin(accountEventDeliveries, eq(accountEventDeliveries.eventId, accountEvents.id))
    .where(and(eq(accountEvents.userId, userId), eq(accountEvents.type, 'profile.updated')));
  return rows;
}

/** The one element of a result the test just produced; a missing one fails the test loudly. */
function only<T>(items: readonly T[]): T {
  const [item] = items;
  if (item === undefined) throw new Error('expected one result');
  return item;
}

function settledNow(): Date {
  return new Date(Date.now() + ACCOUNT_EVENT_FEED_SETTLE_MS + 5_000);
}

describe('announceAppProfileOverrideChange', () => {
  it('broadcasts the generic invalidation and addresses ONE event to the owning application', async () => {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const mention = await seedApp(owner, { displayName: true, bio: true });
    const allo = await seedApp(owner, { bio: true });
    await getDb()
      .insert(appProfiles)
      .values([
        { userId: person, applicationId: mention },
        { userId: person, applicationId: allo },
      ]);

    await announceAppProfileOverrideChange({
      userId: person,
      applicationId: mention,
      fields: ['bio', 'displayName'],
    });

    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith(person, 'profile', ['bio', 'displayName']);
    const events = await eventsFor(person);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'profile.updated',
      username: null,
      retained: false,
      fields: ['bio', 'displayName'],
      applicationId: mention,
    });
    // One delivery for the event, and the other application was never named.
    const deliveries = await getDb()
      .select({ applicationId: accountEventDeliveries.applicationId })
      .from(accountEventDeliveries)
      .where(eq(accountEventDeliveries.eventId, only(events).id));
    expect(deliveries).toEqual([{ applicationId: mention }]);
  });

  it('announces nothing when no effective field changed', async () => {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const app = await seedApp(owner, { bio: true });

    await announceAppProfileOverrideChange({ userId: person, applicationId: app, fields: [] });

    expect(invalidate).not.toHaveBeenCalled();
    expect(await eventsFor(person)).toEqual([]);
  });

  it('records no event for an application that is not active', async () => {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const app = await seedApp(owner, { bio: true }, { status: 'suspended' });

    await announceAppProfileOverrideChange({ userId: person, applicationId: app, fields: ['bio'] });

    expect(await eventsFor(person)).toEqual([]);
  });

  it('records nothing for an application without the profile:events capability, but still broadcasts', async () => {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const app = await seedApp(owner, { bio: true }, { capabilities: ['identity:approval'] });

    await announceAppProfileOverrideChange({ userId: person, applicationId: app, fields: ['bio'] });

    expect(invalidate).toHaveBeenCalledWith(person, 'profile', ['bio']);
    expect(await eventsFor(person)).toEqual([]);
  });

  it('never throws when recording fails after the write committed', async () => {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const app = await seedApp(owner, { bio: true });
    jest
      .spyOn(accountEventsService, 'recordProfileUpdatedEvents')
      .mockRejectedValue(new Error('database went away'));

    await expect(
      announceAppProfileOverrideChange({ userId: person, applicationId: app, fields: ['bio'] }),
    ).resolves.toBeUndefined();
  });

  it('never throws when the broadcast fails', async () => {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const app = await seedApp(owner, { bio: true });
    invalidate.mockImplementation(() => {
      throw new Error('redis down');
    });

    await expect(
      announceAppProfileOverrideChange({ userId: person, applicationId: app, fields: ['bio'] }),
    ).resolves.toBeUndefined();
    expect(await eventsFor(person)).toHaveLength(1);
  });
});

describe('announceDefaultProfileChange', () => {
  async function seedMatrix() {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const other = await seedUser('other');
    // Supports displayName + bio; the person overrides displayName (applied), not bio.
    const masked = await seedApp(owner, { displayName: true, bio: true });
    // Supports bio; known only through the registration ledger.
    const registered = await seedApp(owner, { bio: true });
    // Supports bio, but an override row marked 'app' with a BLANK value falls back to the default.
    const blankOverride = await seedApp(owner, { bio: true });
    // Supports bio; the person never used it.
    const unrelated = await seedApp(owner, { bio: true });
    // Related, but its surface supports nothing the change touched.
    const unsupported = await seedApp(owner, { links: true });
    // Related and supporting, but not active.
    const suspended = await seedApp(owner, { bio: true }, { status: 'suspended' });
    // Related to someone else only.
    const someoneElses = await seedApp(owner, { bio: true });
    // Related and supporting, but has not opted in with `profile:events`.
    const notOptedIn = await seedApp(owner, { bio: true }, { capabilities: [] });

    await getDb()
      .insert(appProfiles)
      .values([
        {
          userId: person,
          applicationId: masked,
          displayName: 'Stage name',
          displayNameSource: 'app',
        },
        { userId: person, applicationId: blankOverride, bio: '   ', bioSource: 'app' },
        { userId: person, applicationId: unsupported },
        { userId: person, applicationId: suspended },
        { userId: person, applicationId: notOptedIn },
      ]);
    await getDb()
      .insert(applicationAccountRegistrations)
      .values([
        { applicationId: registered, userId: person },
        { applicationId: someoneElses, userId: other },
      ]);
    return {
      person,
      masked,
      registered,
      blankOverride,
      unrelated,
      unsupported,
      suspended,
      someoneElses,
      notOptedIn,
    };
  }

  it('fans out only to related, active applications, listing only the fields each one shows', async () => {
    const world = await seedMatrix();

    await announceDefaultProfileChange({
      userId: world.person,
      fields: ['displayName', 'bio', 'avatar'],
    });

    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith(world.person, 'profile', [
      'displayName',
      'bio',
      'avatar',
    ]);
    const byApp = new Map(
      (await eventsFor(world.person)).map((event) => [event.applicationId, event]),
    );
    // masked: displayName is its own override, so only bio affects it.
    expect(byApp.get(world.masked)?.fields).toEqual(['bio']);
    expect(byApp.get(world.registered)?.fields).toEqual(['bio']);
    expect(byApp.get(world.blankOverride)?.fields).toEqual(['bio']);
    // never: no relationship, nothing supported, not active, someone else's relationship, no capability.
    for (const app of [
      world.unrelated,
      world.unsupported,
      world.suspended,
      world.someoneElses,
      world.notOptedIn,
    ]) {
      expect(byApp.has(app)).toBe(false);
    }
    expect(byApp.size).toBe(3);
    // One event per application, each with its own single delivery.
    const ids = [...byApp.values()].map((event) => event.id);
    expect(new Set(ids).size).toBe(3);
    const deliveries = await getDb()
      .select({ eventId: accountEventDeliveries.eventId })
      .from(accountEventDeliveries)
      .where(inArray(accountEventDeliveries.eventId, ids));
    expect(deliveries).toHaveLength(3);
  });

  it('skips an application whose every touched field is shown from its own override', async () => {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const app = await seedApp(owner, { bio: true });
    await getDb()
      .insert(appProfiles)
      .values({ userId: person, applicationId: app, bio: 'Only here', bioSource: 'app' });

    await announceDefaultProfileChange({ userId: person, fields: ['bio'] });

    expect(await eventsFor(person)).toEqual([]);
    // The generic broadcast still goes out: other backends cache the default.
    expect(invalidate).toHaveBeenCalledWith(person, 'profile', ['bio']);
  });

  it('announces nothing for an empty field list', async () => {
    const world = await seedMatrix();
    await announceDefaultProfileChange({ userId: world.person, fields: [] });
    expect(invalidate).not.toHaveBeenCalled();
    expect(await eventsFor(world.person)).toEqual([]);
  });

  it('never throws when recording fails after the write committed', async () => {
    const world = await seedMatrix();
    jest
      .spyOn(accountEventsService, 'recordProfileUpdatedEvents')
      .mockRejectedValue(new Error('database went away'));
    await expect(
      announceDefaultProfileChange({ userId: world.person, fields: ['bio'] }),
    ).resolves.toBeUndefined();
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});

describe('profile.updated token and pull feed', () => {
  async function announced() {
    const owner = await seedUser('owner');
    const person = await seedUser('person');
    const appA = await seedApp(owner, { displayName: true, bio: true }, { type: 'first_party' });
    const appB = await seedApp(owner, { bio: true });
    await getDb()
      .insert(appProfiles)
      .values([
        { userId: person, applicationId: appA },
        { userId: person, applicationId: appB },
      ]);
    // A deletion addressed to appA too, to prove the default feed stays deletions-only.
    await getDb().transaction((tx) =>
      recordAccountDeletedEvent(tx, {
        userId: `gone-${randomUUID()}`,
        username: 'gone',
        retained: false,
      }),
    );
    await announceAppProfileOverrideChange({
      userId: person,
      applicationId: appA,
      fields: ['displayName'],
    });
    await announceAppProfileOverrideChange({
      userId: person,
      applicationId: appB,
      fields: ['bio'],
    });
    return { person, appA, appB };
  }

  function mockJwks(): void {
    jest.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ keys: serviceTokenPublicJwks() }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
  }

  it('signs a token with only { userId, fields, occurredAt }, verified by the public SDK', async () => {
    const { person, appA } = await announced();
    const page = await listAccountEventsForApplication(appA, {
      types: ['profile.updated'],
      now: settledNow(),
    });
    const item = page.events.find((event) => event.type === 'profile.updated');
    expect(item).toBeDefined();
    if (item?.type !== 'profile.updated') throw new Error('no profile.updated item');

    const payload = JSON.parse(
      Buffer.from(only(item.token.split('.').slice(1, 2)), 'base64url').toString(),
    );
    expect(Object.keys(payload.events)).toEqual(['https://oxy.so/events/profile.updated']);
    expect(Object.keys(payload.events['https://oxy.so/events/profile.updated']).sort()).toEqual([
      'fields',
      'occurredAt',
      'userId',
    ]);
    expect(payload.events['https://oxy.so/events/profile.updated']).toMatchObject({
      userId: person,
      fields: ['displayName'],
    });
    expect(payload.aud).toBe(appA);
    expect(JSON.stringify(payload)).not.toContain('bio');

    mockJwks();
    const oxy = new OxyServer({ baseURL: 'https://api.oxy.test' });
    await expect(oxy.accountEvents.verifyEvent(item.token, { audience: appA })).resolves.toEqual({
      eventId: item.eventId,
      type: 'profile.updated',
      userId: person,
      fields: ['displayName'],
      occurredAt: item.occurredAt,
      applicationId: appA,
      issuedAt: payload.iat,
    });
    // The old verifier keeps refusing it, and it cannot be replayed at another application.
    await expect(oxy.accountEvents.verify(item.token, { audience: appA })).rejects.toThrow(
      'unknown event',
    );
    await expect(
      oxy.accountEvents.verifyEvent(item.token, { audience: randomUUID() }),
    ).rejects.toThrow('another application');
  });

  it('serves profile.updated only when asked for, and only the caller its own', async () => {
    const { person, appA, appB } = await announced();

    const dflt = await listAccountEventsForApplication(appA, { now: settledNow() });
    expect(dflt.events.length).toBeGreaterThan(0);
    expect(dflt.events.every((event) => event.type === 'account.deleted')).toBe(true);

    const own = await listAccountEventsForApplication(appA, {
      types: ['profile.updated'],
      now: settledNow(),
    });
    expect(own.events).toHaveLength(1);
    expect(own.events[0]).toMatchObject({
      type: 'profile.updated',
      userId: person,
      fields: ['displayName'],
    });
    expect(Object.keys(only(own.events)).sort()).toEqual([
      'eventId',
      'fields',
      'occurredAt',
      'token',
      'type',
      'userId',
    ]);

    const theirs = await listAccountEventsForApplication(appB, {
      types: ['profile.updated'],
      now: settledNow(),
    });
    expect(theirs.events).toHaveLength(1);
    expect(theirs.events[0]).toMatchObject({ fields: ['bio'] });
    expect(only(own.events).eventId).not.toBe(only(theirs.events).eventId);

    const both = await listAccountEventsForApplication(appA, {
      types: ['account.deleted', 'profile.updated'],
      now: settledNow(),
    });
    expect(both.events.filter((event) => event.type === 'profile.updated')).toHaveLength(1);
  });
});
