import { sql } from '@oxy.so/db/drizzle';
/**
 * `GET /profiles/username/:username` answers an APPLICATION with the profile it shows
 * (OxyHQ/oxy#2602): its override laid over the Oxy default, for the VERIFIED caller
 * application only. Real router, serializer and Postgres; the optional-auth middleware is
 * the one stubbed edge (it sets what a verified credential would).
 *
 * Pinned: parity (no verified application, or none with an applicable override, gets the
 * byte-identical body), the overlay touches only displayName/avatar/bio+description/links,
 * the legal name and everything else are untouched, and no `source` or application list.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';

let caller: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalUserOrServiceAuth: (req: Record<string, unknown>, _res: unknown, next: () => void) => {
    Object.assign(req, caller);
    next();
  },
  resolveViewerId: () => undefined,
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { appProfiles, applications, users } from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import {
  ALLO_APPLICATION_ID,
  MENTION_APPLICATION_ID,
} from '../../scripts/seedOxyApplicationsSpecs';
import { ensureAppProfileSurfaces } from '../../services/appProfileSurfaces.service';
import profilesRouter from '../profiles';

const app = express();
app.use(express.json());
app.use('/profiles', profilesRouter);
app.use(errorHandler);

let username: string;
let userId: string;

beforeAll(async () => {
  await connectPostgres();
  const [owner] = await getDb()
    .insert(users)
    .values({
      username: `overlay${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      nameFirst: 'Ada',
      nameLast: 'Lovelace',
      nameDisplay: 'Ada L.',
      bio: 'Default bio',
      description: 'Default bio',
      avatar: 'default-avatar-file',
    })
    .returning({ id: users.id, username: users.username });
  userId = owner.id;
  username = owner.username ?? '';
  await getDb()
    .insert(applications)
    .values([
      { id: MENTION_APPLICATION_ID, name: 'Mention', ownerAccountId: userId, type: 'first_party' },
      { id: ALLO_APPLICATION_ID, name: 'Allo', ownerAccountId: userId, type: 'first_party' },
    ])
    .onConflictDoUpdate({
      target: applications.id,
      // A row another suite left on this worker's database keeps its id but not its name or status.
      set: { name: sql`excluded.name`, status: 'active', type: 'first_party' },
    });
  await ensureAppProfileSurfaces();
  await getDb()
    .insert(appProfiles)
    .values([
      {
        userId,
        applicationId: MENTION_APPLICATION_ID,
        displayName: 'Mention Ada',
        displayNameSource: 'app',
        avatar: 'mention-avatar-file',
        avatarSource: 'app',
        bio: 'Mention bio',
        bioSource: 'app',
        links: [{ url: 'https://mention.example/ada', title: 'Me' }],
        linksSource: 'app',
      },
      {
        userId,
        applicationId: ALLO_APPLICATION_ID,
        bio: 'Allo bio',
        bioSource: 'app',
        // Allo has no display-name surface: this stored value must never apply.
        displayName: 'Ignored',
        displayNameSource: 'app',
      },
    ]);
});

afterAll(closePostgres);
beforeEach(() => {
  caller = {};
});

/** The profile without the fields an override may replace. */
function withoutOverlaid(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(
      ([key]) => !['name', 'avatar', 'bio', 'description', 'links', 'linksMetadata'].includes(key),
    ),
  );
}

const lookup = () => request(app).get(`/profiles/username/${username}`);
const service = (appId: string, authority: 'first_party' | 'external' = 'first_party') => ({
  serviceApp: { type: 'service', appId, authority, credentialId: 'c', scopes: [] },
});

it('an anonymous caller gets the Oxy default, and every answer varies by Authorization', async () => {
  const res = await lookup();
  expect(res.status).toBe(200);
  expect(res.headers.vary).toContain('Authorization');
  expect(res.body.data).toMatchObject({
    bio: 'Default bio',
    description: 'Default bio',
    avatar: 'default-avatar-file',
    name: { first: 'Ada', last: 'Lovelace', displayName: 'Ada L.' },
  });
  expect(JSON.stringify(res.body)).not.toMatch(/Mention|Allo bio|"source"/);
});

it('is byte-identical for every caller that has no applicable override', async () => {
  const baseline = (await lookup()).text;
  const stranger = await getDb()
    .insert(applications)
    .values({ name: `Other ${randomUUID()}`, ownerAccountId: userId, type: 'third_party' })
    .returning({ id: applications.id });
  for (const next of [
    service(stranger[0].id, 'external'),
    service('not-an-application'),
    // A user bearer with no application, and a bearer bound to an application with no override.
    { user: { _id: userId }, oxyToken: { applicationId: null } },
    { user: { _id: userId }, oxyToken: { applicationId: stranger[0].id } },
    // An application id is a credential's, never a request value.
    {},
  ]) {
    caller = next;
    expect((await lookup().set('X-Application-Id', MENTION_APPLICATION_ID)).text).toBe(baseline);
  }
});

it('Mention sees its own override over the default, and nothing else changes', async () => {
  const baseline = (await lookup()).body.data;
  caller = service(MENTION_APPLICATION_ID);
  const res = await lookup();
  const data = res.body.data;

  expect(res.status).toBe(200);
  expect(data.name).toEqual({ ...baseline.name, displayName: 'Mention Ada' });
  expect(data.name.first).toBe('Ada');
  expect(data.name.last).toBe('Lovelace');
  expect(data.avatar).toBe('mention-avatar-file');
  expect(data.bio).toBe('Mention bio');
  expect(data.description).toBe('Mention bio');
  expect(data.linksMetadata).toEqual([
    { url: 'https://mention.example/ada', title: 'Me', description: '' },
  ]);
  expect(data.links).toEqual(['https://mention.example/ada']);
  // Nothing was added or removed besides those fields.
  expect(withoutOverlaid(data)).toEqual(withoutOverlaid(baseline));
  expect(JSON.stringify(res.body)).not.toMatch(/"source"|Allo bio|Ignored/);
});

it('an application bound bearer is the same caller as its service credential', async () => {
  caller = { user: { _id: userId }, oxyToken: { applicationId: MENTION_APPLICATION_ID } };
  const viaBearer = (await lookup()).text;
  caller = service(MENTION_APPLICATION_ID);
  expect((await lookup()).text).toBe(viaBearer);
});

it("Allo sees its own bio only: Mention's values never reach it, and an unsupported field is ignored", async () => {
  caller = service(ALLO_APPLICATION_ID);
  const res = await lookup();
  const data = res.body.data;
  expect(data.bio).toBe('Allo bio');
  expect(data.description).toBe('Allo bio');
  expect(data.name.displayName).toBe('Ada L.');
  expect(data.avatar).toBe('default-avatar-file');
  expect(JSON.stringify(res.body)).not.toMatch(/Mention|mention-avatar|Ignored/);
});
