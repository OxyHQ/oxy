/**
 * The names of an ORGANIZATION account (OxyHQ/oxy#2602, point 6), against a REAL
 * Postgres.
 *
 * - ONE legal name, `organization_profiles.legal_name`: it is not a profile field,
 *   no application can override it, and the resolver never returns it.
 * - ONE optional global display name, `users.name_display`: every application shows
 *   it by default; with none, the composition every public profile already uses
 *   applies, and with nothing at all the display name is absent (consumers fall back
 *   to the handle).
 * - An application with a profile surface may override the DISPLAY name for itself,
 *   exactly as for a person; the legal name and the default stay untouched.
 */

import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { appProfileSurfaces } from '../../db/schema/appProfileSurfaces';
import { appProfiles } from '../../db/schema/appProfiles';
import { applications } from '../../db/schema/applications';
import { organizationProfiles } from '../../db/schema/organizationProfiles';
import { users } from '../../db/schema/users';
import { loadOxyDefaults, loadResolvedProfile } from '../profileResolution.service';

jest.setTimeout(60_000);

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

const LEGAL_NAME = 'Acme Holdings Private Limited';

async function seedOrganization(nameDisplay?: string, name?: { first?: string; last?: string }) {
  const suffix = randomUUID().slice(0, 8);
  return getDb().transaction(async (tx) => {
    const [account] = await tx
      .insert(users)
      .values({
        username: `org-names-${suffix}`,
        kind: 'organization',
        nameDisplay,
        nameFirst: name?.first,
        nameLast: name?.last,
      })
      .returning({ id: users.id });
    await tx
      .insert(organizationProfiles)
      .values({ accountId: account.id, claimStatus: 'claimed', legalName: LEGAL_NAME });
    return account.id;
  });
}

describe('an organization account resolves its names', () => {
  it('shows the global display name by default and never the legal name', async () => {
    const accountId = await seedOrganization('Acme');
    const defaults = await loadOxyDefaults(accountId);
    expect(defaults?.accountType).toBe('organization');
    expect(defaults?.defaults.displayName).toBe('Acme');
    expect(JSON.stringify(defaults)).not.toContain(LEGAL_NAME);

    const [profile] = await getDb()
      .select({ legalName: organizationProfiles.legalName })
      .from(organizationProfiles)
      .where(eq(organizationProfiles.accountId, accountId));
    expect(profile?.legalName).toBe(LEGAL_NAME);
  });

  it('falls back exactly as every public profile does, and to nothing when there is no name', async () => {
    const composed = await loadOxyDefaults(
      await seedOrganization(undefined, { first: 'Acme', last: 'Co' }),
    );
    expect(composed?.defaults.displayName).toBe('Acme Co');
    const nameless = await loadOxyDefaults(await seedOrganization());
    expect(nameless?.defaults.displayName).toBeNull();
  });

  it('lets an application override the display name for itself without touching the default or the legal name', async () => {
    const accountId = await seedOrganization('Acme');
    const suffix = randomUUID().slice(0, 8);
    const [application] = await getDb()
      .insert(applications)
      .values({ name: `Org names ${suffix}`, ownerAccountId: accountId })
      .returning({ id: applications.id });
    const [withSurface] = await getDb()
      .insert(applications)
      .values({ name: `Org names surface ${suffix}`, ownerAccountId: accountId })
      .returning({ id: applications.id });
    await getDb()
      .insert(appProfileSurfaces)
      .values({ applicationId: withSurface.id, supportsDisplayName: true });
    await getDb().insert(appProfiles).values({
      userId: accountId,
      applicationId: withSurface.id,
      displayName: 'Acme Studio',
      displayNameSource: 'app',
    });

    const overridden = await loadResolvedProfile(accountId, withSurface.id);
    expect(overridden?.profile.displayName).toBe('Acme Studio');
    expect(overridden?.source.displayName).toBe('app');
    expect(overridden?.accountType).toBe('organization');

    // Another application, with no surface, still shows the global default.
    const other = await loadResolvedProfile(accountId, application.id);
    expect(other?.profile.displayName).toBe('Acme');
    expect(other?.source.displayName).toBe('oxy');

    expect(JSON.stringify([overridden, other])).not.toContain(LEGAL_NAME);
    const [profile] = await getDb()
      .select({ legalName: organizationProfiles.legalName })
      .from(organizationProfiles)
      .where(eq(organizationProfiles.accountId, accountId));
    expect(profile?.legalName).toBe(LEGAL_NAME);
  });
});
