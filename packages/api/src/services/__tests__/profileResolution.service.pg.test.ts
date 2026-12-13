/**
 * The resolver's reads (OxyHQ/oxy#2602), against a REAL Postgres: which accounts it
 * serves, the Oxy default it composes, that an override only ever applies through a
 * surface that supports the field, that an account with NO override reads exactly
 * the default for every application, and that no legal-name part is returned.
 */

import { randomUUID } from 'node:crypto';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { appProfileSurfaces } from '../../db/schema/appProfileSurfaces';
import { appProfiles } from '../../db/schema/appProfiles';
import { applications } from '../../db/schema/applications';
import { organizationProfiles } from '../../db/schema/organizationProfiles';
import { userLinkMetadata } from '../../db/schema/userLinkMetadata';
import { users } from '../../db/schema/users';
import {
  loadAppProfileContext,
  loadOxyDefaults,
  loadResolvedProfile,
} from '../profileResolution.service';

jest.setTimeout(60_000);

beforeAll(connectPostgres);
afterAll(closePostgres);

async function person(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const [row] = await getDb()
    .insert(users)
    .values({ username: `pr${suffix}`, email: `pr-${suffix}@example.test`, ...fields })
    .returning({ id: users.id });
  return row.id;
}

async function organization(): Promise<string> {
  return getDb().transaction(async (tx) => {
    const suffix = randomUUID().slice(0, 8);
    const [row] = await tx
      .insert(users)
      .values({ username: `org${suffix}`, kind: 'organization', nameDisplay: 'Acme Ltd' })
      .returning({ id: users.id });
    await tx.insert(organizationProfiles).values({ accountId: row.id, claimStatus: 'claimed' });
    return row.id;
  });
}

type Supports = Partial<{ displayName: boolean; avatar: boolean; bio: boolean; links: boolean }>;

/** An application, with a surface when `supports` is given. */
async function app(ownerId: string, supports?: Supports): Promise<string> {
  const [row] = await getDb()
    .insert(applications)
    .values({ name: `App ${randomUUID().slice(0, 8)}`, ownerAccountId: ownerId })
    .returning({ id: applications.id });
  if (supports) {
    await getDb()
      .insert(appProfileSurfaces)
      .values({
        applicationId: row.id,
        supportsDisplayName: supports.displayName ?? false,
        supportsAvatar: supports.avatar ?? false,
        supportsBio: supports.bio ?? false,
        supportsLinks: supports.links ?? false,
        ...(supports.links ? { linksMax: 2 } : {}),
      });
  }
  return row.id;
}

const EVERYTHING = { displayName: true, avatar: true, bio: true, links: true } as const;

async function overrideAll(userId: string, applicationId: string): Promise<void> {
  await getDb()
    .insert(appProfiles)
    .values({
      userId,
      applicationId,
      displayName: 'App Name',
      avatar: 'app-avatar',
      bio: 'App bio',
      links: [
        { url: 'https://app.example/1', title: 'One' },
        { url: 'https://app.example/2' },
        { url: 'https://app.example/3', title: 'Three' },
      ],
      displayNameSource: 'app',
      avatarSource: 'app',
      bioSource: 'app',
      linksSource: 'app',
      version: 5,
    });
}

describe('loadOxyDefaults', () => {
  it('resolves a live local account: the public name composition, avatar, bio, ordered links', async () => {
    const id = await person({
      nameFirst: 'Ada',
      nameLast: 'Lovelace',
      avatar: 'avatar-file',
      bio: 'A bio',
    });
    await getDb()
      .insert(userLinkMetadata)
      .values([
        { userId: id, position: 1, url: 'https://two.example', title: 'Two' },
        { userId: id, position: 0, url: 'https://one.example', title: null },
      ]);

    const defaults = await loadOxyDefaults(id);

    expect(defaults).toEqual({
      userId: id,
      accountType: 'person',
      defaults: {
        displayName: 'Ada Lovelace',
        avatar: 'avatar-file',
        bio: 'A bio',
        links: [
          { url: 'https://one.example', title: '' },
          { url: 'https://two.example', title: 'Two' },
        ],
      },
    });
  });

  it('prefers the explicit display name and never returns the legal name parts', async () => {
    const id = await person({
      nameFirst: 'Legalfirst',
      nameLast: 'Legallast',
      nameDisplay: 'Public Name',
    });

    const defaults = await loadOxyDefaults(id);

    expect(defaults?.defaults.displayName).toBe('Public Name');
    const serialized = JSON.stringify(defaults);
    expect(serialized).not.toContain('Legalfirst');
    expect(serialized).not.toContain('Legallast');
    expect(Object.keys(defaults ?? {}).sort()).toEqual(['accountType', 'defaults', 'userId']);
    expect(Object.keys(defaults?.defaults ?? {}).sort()).toEqual([
      'avatar',
      'bio',
      'displayName',
      'links',
    ]);
  });

  it('has no display name when the account has none, and nulls for blank avatar and bio', async () => {
    const id = await person({ avatar: '   ', bio: '  ', description: '' });
    expect((await loadOxyDefaults(id))?.defaults).toEqual({
      displayName: null,
      avatar: null,
      bio: null,
      links: [],
    });
  });

  it('falls back to description when bio is blank', async () => {
    const id = await person({ bio: ' ', description: 'Old description' });
    expect((await loadOxyDefaults(id))?.defaults.bio).toBe('Old description');
  });

  it('is null for a federated, an archived and an unknown account', async () => {
    const federated = await person({ type: 'federated', federationDomain: 'remote.example' });
    const archived = await person({ accountStatus: 'archived' });
    expect(await loadOxyDefaults(federated)).toBeNull();
    expect(await loadOxyDefaults(archived)).toBeNull();
    expect(await loadOxyDefaults('f'.repeat(24))).toBeNull();
  });

  it('classifies an organization account as an organization, personal and bot accounts as a person', async () => {
    expect((await loadOxyDefaults(await organization()))?.accountType).toBe('organization');
    expect((await loadOxyDefaults(await person()))?.accountType).toBe('person');
    expect((await loadOxyDefaults(await person({ kind: 'bot' })))?.accountType).toBe('person');
    expect((await loadOxyDefaults(await person({ kind: 'channel' })))?.accountType).toBe(
      'organization',
    );
  });
});

describe('loadAppProfileContext', () => {
  it('has neither a surface nor an override for an application with no surface', async () => {
    const owner = await person();
    const bare = await app(owner);
    expect(await loadAppProfileContext(owner, bare)).toEqual({ surface: null, override: null });
    expect(await loadAppProfileContext(owner, 'a'.repeat(24))).toEqual({
      surface: null,
      override: null,
    });
  });

  it('has the surface and no override when the account holds no row', async () => {
    const owner = await person();
    const applicationId = await app(owner, EVERYTHING);
    const context = await loadAppProfileContext(owner, applicationId);
    expect(context.override).toBeNull();
    expect(context.surface).toEqual({
      supportsDisplayName: true,
      supportsAvatar: true,
      supportsBio: true,
      supportsLinks: true,
      bioMaxLength: null,
      linksMax: 2,
    });
  });

  it('reads only THIS account and THIS application row', async () => {
    const owner = await person();
    const other = await person();
    const first = await app(owner, EVERYTHING);
    const second = await app(owner, { bio: true });
    await overrideAll(owner, first);
    await overrideAll(other, second);

    const mine = await loadAppProfileContext(owner, first);
    expect(mine.override).toMatchObject({ displayName: 'App Name', bio: 'App bio', version: 5 });
    // The other application has no row for `owner`, and `other`'s row there is not theirs to read.
    expect((await loadAppProfileContext(owner, second)).override).toBeNull();
    expect((await loadAppProfileContext(other, first)).override).toBeNull();
  });

  it('reports no surface (and no override) for a row whose application has no surface: it is inert', async () => {
    const owner = await person();
    const bare = await app(owner);
    await overrideAll(owner, bare);
    expect(await loadAppProfileContext(owner, bare)).toEqual({ surface: null, override: null });
  });
});

describe('loadResolvedProfile', () => {
  it('is null for an account the application cannot read, whatever the application', async () => {
    const owner = await person();
    const applicationId = await app(owner, EVERYTHING);
    expect(await loadResolvedProfile('e'.repeat(24), applicationId)).toBeNull();
    expect(
      await loadResolvedProfile(await person({ accountStatus: 'archived' }), applicationId),
    ).toBeNull();
    expect(
      await loadResolvedProfile(
        await person({ type: 'federated', federationDomain: 'x.example' }),
        applicationId,
      ),
    ).toBeNull();
  });

  it('with NO override row, equals the Oxy default for every application, with and without a surface', async () => {
    const owner = await person();
    const subject = await person({
      nameFirst: 'Ada',
      nameLast: 'Lovelace',
      avatar: 'avatar-file',
      description: 'Only a description',
    });
    await getDb()
      .insert(userLinkMetadata)
      .values({ userId: subject, position: 0, url: 'https://one.example', title: 'One' });
    const expected = (await loadOxyDefaults(subject))?.defaults;
    expect(expected?.bio).toBe('Only a description');

    const applications = [
      await app(owner),
      await app(owner, EVERYTHING),
      await app(owner, { bio: true }),
      await app(owner, { displayName: true }),
      'd'.repeat(24),
    ];
    for (const applicationId of applications) {
      const resolved = await loadResolvedProfile(subject, applicationId);
      expect(resolved?.profile).toEqual(expected);
      expect(resolved?.source).toEqual({
        displayName: 'oxy',
        avatar: 'oxy',
        bio: 'oxy',
        links: 'oxy',
      });
      expect(resolved?.version).toBe(0);
      expect(resolved?.accountType).toBe('person');
      expect(resolved?.userId).toBe(subject);
    }
  });

  it('answers a surface-less application in the same shape as a supported one, with supports all false', async () => {
    const owner = await person();
    const subject = await person({ nameFirst: 'Ada' });
    const bare = await app(owner);
    const supported = await app(owner, EVERYTHING);

    const without = await loadResolvedProfile(subject, bare);
    const withSurface = await loadResolvedProfile(subject, supported);

    expect(without?.supports).toMatchObject({
      displayName: false,
      avatar: false,
      bio: false,
      links: false,
    });
    expect(withSurface?.supports).toMatchObject({ displayName: true, links: true });
    expect(Object.keys(without ?? {}).sort()).toEqual(Object.keys(withSurface ?? {}).sort());
  });

  it('applies the override of a supported field only and caps links at the surface maximum', async () => {
    const owner = await person();
    const subject = await person({ nameFirst: 'Ada', nameLast: 'Lovelace', bio: 'Default bio' });
    const applicationId = await app(owner, EVERYTHING);
    await overrideAll(subject, applicationId);

    const resolved = await loadResolvedProfile(subject, applicationId);

    expect(resolved?.profile).toEqual({
      displayName: 'App Name',
      avatar: 'app-avatar',
      bio: 'App bio',
      links: [
        { url: 'https://app.example/1', title: 'One' },
        { url: 'https://app.example/2', title: '' },
      ],
    });
    expect(resolved?.source).toEqual({
      displayName: 'app',
      avatar: 'app',
      bio: 'app',
      links: 'app',
    });
    expect(resolved?.version).toBe(5);
  });

  it('leaves a field the surface does not support at the default, even with an "app" row', async () => {
    const owner = await person();
    const subject = await person({
      nameFirst: 'Ada',
      nameLast: 'Lovelace',
      bio: 'Default bio',
      avatar: 'mine',
    });
    const bioOnly = await app(owner, { bio: true });
    await overrideAll(subject, bioOnly);

    const resolved = await loadResolvedProfile(subject, bioOnly);

    expect(resolved?.profile).toMatchObject({
      displayName: 'Ada Lovelace',
      avatar: 'mine',
      bio: 'App bio',
      links: [],
    });
    expect(resolved?.source).toEqual({
      displayName: 'oxy',
      avatar: 'oxy',
      bio: 'app',
      links: 'oxy',
    });
  });

  it('treats an override on an application WITHOUT a surface as inert', async () => {
    const owner = await person();
    const subject = await person({ nameFirst: 'Ada', nameLast: 'Lovelace', bio: 'Default bio' });
    const bare = await app(owner);
    await overrideAll(subject, bare);

    const resolved = await loadResolvedProfile(subject, bare);

    expect(resolved?.profile).toEqual((await loadOxyDefaults(subject))?.defaults);
    expect(resolved?.source).toEqual({
      displayName: 'oxy',
      avatar: 'oxy',
      bio: 'oxy',
      links: 'oxy',
    });
    expect(resolved?.version).toBe(0);
  });

  it('falls back to the default for an "app" field whose stored value is blank', async () => {
    const owner = await person();
    const subject = await person({ nameFirst: 'Ada', bio: 'Default bio' });
    const applicationId = await app(owner, EVERYTHING);
    await getDb().insert(appProfiles).values({
      userId: subject,
      applicationId,
      bio: '  ',
      bioSource: 'app',
      displayNameSource: 'app',
    });

    const resolved = await loadResolvedProfile(subject, applicationId);

    expect(resolved?.profile.bio).toBe('Default bio');
    expect(resolved?.profile.displayName).toBe('Ada');
    expect(resolved?.source.bio).toBe('oxy');
  });

  it('never returns the legal name parts, with or without an override', async () => {
    const owner = await person();
    const subject = await person({
      nameFirst: 'Legalfirst',
      nameLast: 'Legallast',
      nameDisplay: 'Public Name',
    });
    const applicationId = await app(owner, EVERYTHING);
    await overrideAll(subject, applicationId);

    for (const resolved of [
      await loadResolvedProfile(subject, applicationId),
      await loadResolvedProfile(subject, await app(owner)),
    ]) {
      const serialized = JSON.stringify(resolved);
      expect(serialized).not.toContain('Legalfirst');
      expect(serialized).not.toContain('Legallast');
    }
  });

  it('labels an organization account as an organization', async () => {
    const owner = await person();
    const applicationId = await app(owner, EVERYTHING);
    const resolved = await loadResolvedProfile(await organization(), applicationId);
    expect(resolved?.accountType).toBe('organization');
    expect(resolved?.profile.displayName).toBe('Acme Ltd');
  });
});
