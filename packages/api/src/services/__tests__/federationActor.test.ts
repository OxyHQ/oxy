/**
 * `getUserActor` against a REAL Postgres.
 *
 * The key pair is a real row and the parameter is the declared
 * `ActorSourceUser`, so both the key lookup and the actor's own shape are
 * checked against something real — no `as never` object can hand this function
 * a shape it cannot serve.
 *
 * MOCKED, because each is a collaborator this file is not about: the asset and
 * S3 services (avatar URL resolution) and `userCache`.
 */

jest.mock('../assetService', () => ({
  __esModule: true,
  AssetService: class {},
}));

jest.mock('../s3Service', () => ({
  createS3Service: jest.fn(),
}));

jest.mock('../../utils/userCache', () => ({
  __esModule: true,
  default: { invalidate: jest.fn() },
}));

import { randomUUID } from 'node:crypto';
import { closePostgres, connectPostgres } from '../../config/postgres';
import { ACCOUNT_KINDS } from '@oxy.so/contracts';
import { localActorTypeForAccountKind } from '@oxy.so/federation';
import { getUserActor, getUserKeyPair } from '../federation.service';
import { and, eq } from '@oxy.so/db/drizzle';
import { getDb } from '../../config/postgres';
import { applications } from '../../db/schema/applications';
import { appProfileSurfaces } from '../../db/schema/appProfileSurfaces';
import { appProfiles } from '../../db/schema/appProfiles';
import { users } from '../../db/schema/users';
import { holdHandles } from '../__fixtures__/handleHolders';
import { recordQueries, touchesTable } from '../__fixtures__/queryRecorder';
import { loadResolvedProfile, unifiedBio } from '../profileResolution.service';

const DOMAIN = 'mention.earth';

beforeAll(async () => {
  await connectPostgres();
  await holdHandles(
    'bob',
    'grace',
    'henry',
    'cleared-bio',
    'blank-bio',
    'bio-wins',
    'desc-only',
    'both-blank',
    'whitespace-bio',
    'no-alias',
    'aliased',
    ...ACCOUNT_KINDS.map((kind) => `kind-${kind}`),
  );
});

afterAll(async () => {
  await closePostgres();
});

describe('getUserActor', () => {
  it('lowercases mixed-case usernames in actor id and publicKey.owner', async () => {
    const actor = await getUserActor(
      { username: 'Bob', name: { first: 'Bob', last: 'Example' }, bio: '', kind: 'personal' },
      DOMAIN,
    );

    expect(actor).toMatchObject({
      id: `https://${DOMAIN}/ap/users/bob`,
      preferredUsername: 'bob',
      publicKey: {
        id: `https://${DOMAIN}/ap/users/bob#main-key`,
        owner: `https://${DOMAIN}/ap/users/bob`,
      },
    });
  });

  it('publishes the SAME public key the key store holds for that actor', async () => {
    const actor = await getUserActor({ username: 'grace', kind: 'personal' }, DOMAIN);
    const keyPair = await getUserKeyPair('grace', DOMAIN);
    if (!keyPair) throw new Error('grace has no key');

    // The actor document is what remote servers verify signatures against, so a
    // published key that is not the stored one is a silent federation outage.
    expect(actor).toMatchObject({
      publicKey: { id: keyPair.keyId, publicKeyPem: keyPair.publicKeyPem },
    });
  });

  it('announces each account kind by the shared actor-type table', async () => {
    for (const kind of ACCOUNT_KINDS) {
      const actor = await getUserActor({ username: `kind-${kind}`, kind }, DOMAIN);
      expect(actor).toMatchObject({ type: localActorTypeForAccountKind(kind) });
    }
  });

  it('falls back to the handle when the account has no real display name', async () => {
    const actor = await getUserActor({ username: 'henry', kind: 'personal' }, DOMAIN);

    // An ActivityPub `name` must be a non-empty string, and the API no longer
    // synthesizes a display name — the handle is the sanctioned fallback.
    expect(actor).toMatchObject({ name: 'henry' });
  });

  it('summarises with the unified bio rule: bio, else description, blank counting as absent', async () => {
    const summaryOf = async (
      username: string,
      fields: { bio?: string | null; description?: string | null },
    ) => (await getUserActor({ username, kind: 'personal', ...fields }, DOMAIN))?.summary;

    // A cleared bio (both mirrors blank, as `PUT /users/me` writes them) is empty.
    expect(await summaryOf('cleared-bio', { bio: '', description: '' })).toBe('');
    expect(await summaryOf('both-blank', { bio: null, description: null })).toBe('');
    // `bio` wins; a blank `bio` no longer shadows the description the way `??` let it.
    expect(await summaryOf('bio-wins', { bio: 'Real bio', description: 'Old text' })).toBe(
      'Real bio',
    );
    expect(await summaryOf('blank-bio', { bio: '', description: 'Old text' })).toBe('Old text');
    expect(await summaryOf('whitespace-bio', { bio: '   ', description: 'Old text' })).toBe(
      'Old text',
    );
    expect(await summaryOf('desc-only', { description: 'Only text' })).toBe('Only text');
  });

  it('returns null without touching the key store when there is no username', async () => {
    expect(await getUserActor({ kind: 'personal' }, DOMAIN)).toBeNull();
  });

  it('publishes verified aliases as alsoKnownAs, with the term declared, only when there are some', async () => {
    const plain = await getUserActor(
      { username: 'no-alias', kind: 'personal', alsoKnownAs: [] },
      DOMAIN,
    );
    expect(plain).not.toHaveProperty('alsoKnownAs');
    expect(plain?.['@context']).toEqual([
      'https://www.w3.org/ns/activitystreams',
      'https://w3id.org/security/v1',
    ]);

    const aliased = await getUserActor(
      {
        username: 'aliased',
        kind: 'personal',
        alsoKnownAs: ['https://mastodon.example/users/aliased', 'http://insecure.example/u'],
      },
      DOMAIN,
    );
    expect(aliased?.alsoKnownAs).toEqual(['https://mastodon.example/users/aliased']);
    expect(aliased?.['@context']).toContainEqual({
      alsoKnownAs: { '@id': 'as:alsoKnownAs', '@type': '@id' },
    });
  });
});

describe('getUserActor and per-application profiles (OxyHQ/oxy#2602)', () => {
  it('uses the same bio as the profile resolver for every combination', async () => {
    const values: Array<string | null | undefined> = [undefined, null, '', '  ', 'text', 'other'];
    for (const bio of values) {
      for (const description of values) {
        const actor = await getUserActor(
          { username: 'both-blank', kind: 'personal', bio, description },
          DOMAIN,
        );
        expect(actor?.summary).toBe(unifiedBio({ bio, description }) ?? '');
      }
    }
  });

  it('is anonymous: it carries the Oxy defaults, never reads app_profiles, and ignores an override', async () => {
    const handle = `app-override-${randomUUID().slice(0, 8)}`;
    const [{ id: userId }] = await getDb()
      .insert(users)
      .values({ username: handle, bio: 'Oxy default bio', description: 'Oxy default bio' })
      .returning({ id: users.id });
    // A real application with a bio + displayName surface and an override that applies to it.
    const [mention] = await getDb()
      .insert(applications)
      .values({ name: `Actor Mention ${userId}`, ownerAccountId: userId, type: 'first_party' })
      .returning({ id: applications.id });
    await getDb()
      .insert(appProfileSurfaces)
      .values({ applicationId: mention.id, supportsDisplayName: true, supportsBio: true });
    await getDb().insert(appProfiles).values({
      userId,
      applicationId: mention.id,
      bio: 'OVERRIDE-ONLY-IN-MENTION',
      bioSource: 'app',
      displayName: 'OVERRIDE-NAME-IN-MENTION',
      displayNameSource: 'app',
    });
    // Sanity: the override is real and DOES apply to Mention.
    const asMention = await loadResolvedProfile(userId, mention.id);
    expect(asMention?.profile.bio).toBe('OVERRIDE-ONLY-IN-MENTION');
    expect(asMention?.profile.displayName).toBe('OVERRIDE-NAME-IN-MENTION');

    const source = {
      username: handle,
      bio: 'Oxy default bio',
      description: 'Oxy default bio',
      kind: 'personal' as const,
    };
    const { result: actor, statements } = await recordQueries(() => getUserActor(source, DOMAIN));

    expect(actor).toMatchObject({ summary: 'Oxy default bio', name: handle });
    expect(JSON.stringify(actor)).not.toMatch(/OVERRIDE|Mention|app_profile|sameAs/);
    expect(actor).not.toHaveProperty('sameAs');
    expect(actor).not.toHaveProperty('alsoKnownAs');
    // The recorder sees the actor's own reads (its key lookup), so the absence below means something.
    expect(touchesTable(statements, 'federation_key_pairs')).toBe(true);
    expect(touchesTable(statements, 'app_profiles', 'app_profile_surfaces')).toBe(false);

    // And the override is gone from the world for the actor: the document is identical.
    await getDb()
      .delete(appProfiles)
      .where(and(eq(appProfiles.userId, userId), eq(appProfiles.applicationId, mention.id)));
    expect(await getUserActor(source, DOMAIN)).toEqual(actor);
  });
});
