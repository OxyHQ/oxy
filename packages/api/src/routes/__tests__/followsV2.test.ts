/**
 * `/v2/follows` and `/v2/follow-targets` over real HTTP.
 *
 * The service tests take a `FollowCapability` as an argument, which means they
 * assume the answer to the question these routes exist to ask: WHO is asking,
 * and what did the user let them do. Here nothing is assumed — the rows are
 * real (`auth_sessions` → `applications` → `app_grants`), the capability is
 * resolved by the shipped code, and the only thing mocked is the auth
 * middleware, because verifying a token is a different subject.
 *
 * What that buys, and what a service test cannot: proof that the routes are
 * mounted where the server says, that Oxy's own apps reach a person's follows
 * with no grant at all (ADR 0066, oxy#2362), that a third party without a grant
 * is refused, and that a grant missing one scope refuses exactly the operations
 * that scope covers and no others.
 */

import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import { eq } from '@oxy.so/db/drizzle';

const mockAuthMiddleware = jest.fn();
const mockServiceAuthMiddleware = jest.fn();
jest.mock('../../middleware/auth', () => ({
  authMiddleware: (...args: unknown[]) => mockAuthMiddleware(...args),
  serviceAuthMiddleware: (...args: unknown[]) => mockServiceAuthMiddleware(...args),
}));

// A bearer starting `svc-` reads as a verified service token; verifying one is
// a different subject (serviceToken tests), so only the routing is stubbed.
jest.mock('../../middleware/serviceToken', () => ({
  ...jest.requireActual('../../middleware/serviceToken'),
  verifyServiceToken: (token: string) => ({ ok: token.startsWith('svc-') }),
}));

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { appGrants } from '../../db/schema/appGrants';
import {
  applicationRecognition,
  applicationWebOrigins,
} from '../../db/schema/applicationRecognition';
import { applications } from '../../db/schema/applications';
import { authSessions } from '../../db/schema/authSessions';
import { firstPartyDelegationActivity } from '../../db/schema/firstPartyDelegationActivity';
import { followRelationships } from '../../db/schema/followRelationships';
import { followTargets } from '../../db/schema/followTargets';
import { topics } from '../../db/schema/topics';
import { users } from '../../db/schema/users';
import { MENTION_APPLICATION_ID } from '../../scripts/seedOxyApplicationsSpecs';
import { errorHandler } from '../../middleware/errorHandler';
import followsRouter, { meFollowsRouter } from '../follows.v2.routes';
import followRegistryRouter from '../followRegistry.v2.routes';

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

let server: http.Server;
let counter = 0;

const unique = (prefix: string) => `${prefix}${(counter += 1)}`;

async function request(
  method: string,
  path: string,
  payload?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<JsonResponse> {
  const { port } = server.address() as AddressInfo;
  const hasBody = method !== 'GET';
  const body = hasBody ? JSON.stringify(payload ?? {}) : '';
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method,
        host: '127.0.0.1',
        port,
        path,
        headers: {
          // `content-length` on a GET with nothing written makes the server wait
          // for a body that never arrives — every request hangs, and the failure
          // reads as the route being broken rather than the helper.
          ...(hasBody
            ? {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(body),
              }
            : {}),
          // Keep-alive sockets otherwise hold `server.close()` open past the
          // hook timeout.
          connection: 'close',
          ...extraHeaders,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: raw ? JSON.parse(raw) : {} });
        });
      },
    );
    req.on('error', reject);
    if (hasBody) req.write(body);
    req.end();
  });
}

/**
 * Mint a user, a THIRD-PARTY application, an authorization and a grant with
 * these scopes, signed in on the isolated session such an application gets
 * (`oxyToken.applicationId` names it).
 */
async function signIn(
  scopes: string[],
  options: { ownedByUser?: boolean } = {},
): Promise<{ userId: string; applicationId: string }> {
  const db = getDb();
  const [user] = await db.insert(users).values({}).returning({ id: users.id });
  let ownerId = user.id;
  if (options.ownedByUser === false) {
    const [owner] = await db.insert(users).values({}).returning({ id: users.id });
    ownerId = owner.id;
  }
  const [app] = await db
    .insert(applications)
    .values({ name: unique('App '), status: 'active', ownerAccountId: ownerId })
    .returning({ id: applications.id });

  const sessionId = unique('session-');
  await db.insert(authSessions).values({
    sessionToken: unique('token-'),
    applicationId: app.id,
    authorizedSessionId: sessionId,
    authorizedUserId: user.id,
    status: 'authorized',
    // NOT NULL with no default. An hour is arbitrary and irrelevant: nothing on
    // this path reads it, but the column is the schema's and the test has to
    // satisfy it rather than route around it.
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  await db.insert(appGrants).values({ userId: user.id, applicationId: app.id, scopes });

  signInAs(user.id, sessionId, { applicationId: app.id });

  return { userId: user.id, applicationId: app.id };
}

/** Authenticate the next requests as this session; `applicationId` set is an isolated session. */
function signInAs(
  userId: string,
  sessionId: string,
  token: { applicationId?: string | null; hostApplicationId?: string } = {},
) {
  mockAuthMiddleware.mockImplementation(
    (
      req: { user?: unknown; sessionId?: string; oxyToken?: unknown },
      _res: unknown,
      next: () => void,
    ) => {
      req.user = { id: userId };
      req.sessionId = sessionId;
      req.oxyToken = {
        sessionId,
        applicationId: token.applicationId ?? null,
        ...(token.hostApplicationId
          ? { host: { applicationId: token.hostApplicationId, platform: 'oxyos' } }
          : {}),
      };
      next();
    },
  );
}

async function newUser(): Promise<string> {
  const [user] = await getDb().insert(users).values({}).returning({ id: users.id });
  return user.id;
}

/** Mention, as the registry has it: a live first-party application with its web origins. */
async function ensureMention(): Promise<void> {
  const db = getDb();
  const owner = await newUser();
  await db
    .insert(applications)
    .values({
      id: MENTION_APPLICATION_ID,
      name: 'Mention',
      status: 'active',
      type: 'first_party',
      ownerAccountId: owner,
    })
    .onConflictDoNothing();
  await db
    .insert(applicationRecognition)
    .values({ applicationId: MENTION_APPLICATION_ID })
    .onConflictDoNothing();
  await db
    .insert(applicationWebOrigins)
    .values([
      { origin: 'https://mention.earth', applicationId: MENTION_APPLICATION_ID },
      { origin: 'https://mention.org', applicationId: MENTION_APPLICATION_ID },
    ])
    .onConflictDoNothing();
}

/** A brand-new account signed in through Mention: an authorization, and no grant of any kind. */
async function signInToMention(): Promise<{ userId: string; sessionId: string }> {
  await ensureMention();
  const userId = await newUser();
  const sessionId = unique('mention-session-');
  await getDb()
    .insert(authSessions)
    .values({
      sessionToken: unique('token-'),
      applicationId: MENTION_APPLICATION_ID,
      authorizedSessionId: sessionId,
      authorizedUserId: userId,
      status: 'authorized',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
  // The shared device session: no application is bound to it.
  signInAs(userId, sessionId);
  return { userId, sessionId };
}

/** A registered kind in a namespace this application owns, plus one target. */
async function registerTarget(kindSuffix = 'thing') {
  const ns = unique('rt');
  const claim = await request('POST', '/v2/follow-targets/namespaces', { namespace: ns });
  expect(claim.status).toBe(200);
  const kind = `${ns}.${kindSuffix}`;
  expect((await request('POST', '/v2/follow-targets/kinds', { kind })).status).toBe(200);

  const target = await request('POST', '/v2/follow-targets', {
    uri: unique('https://example.test/things/'),
    kind,
  });
  expect(target.status).toBe(200);
  return { kind, targetId: (target.body.data as { id: string }).id };
}

const ALL_SCOPES = [
  'follows:read',
  'follows:write',
  'follows:context:write',
  'follow-targets:register',
];

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  // Mounted exactly as `server.ts` mounts them, so a path change there breaks
  // a test rather than a client.
  app.use('/v2/follows', followsRouter);
  app.use('/v2/me', meFollowsRouter);
  app.use('/v2/follow-targets', followRegistryRouter);
  app.use(errorHandler);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

describe("Oxy's own apps never need a grant (ADR 0066, oxy#2362)", () => {
  it('answers a brand-new Mention account its (empty) topic follows', async () => {
    await signInToMention();

    const res = await request('GET', '/v2/me/follows?kind=oxy.topic&limit=100', undefined, {
      origin: 'https://mention.org',
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ follows: [] });
  });

  it('follows, disables in Mention, and lists it, all without a grant', async () => {
    // A third party registers the target; the follow is the person's, in Mention.
    await signIn(ALL_SCOPES);
    const { targetId, kind } = await registerTarget();
    await signInToMention();

    const followed = await request('PUT', `/v2/follows/${targetId}`);
    expect(followed.status).toBe(200);
    const { relationshipId } = followed.body.data as { relationshipId: string };

    const disabled = await request('PUT', `/v2/follows/${relationshipId}/context`, {
      mode: 'disabled',
    });
    expect(disabled.status).toBe(200);

    const list = await request('GET', '/v2/me/follows');
    expect(list.status).toBe(200);
    expect((list.body.data as { follows: unknown[] }).follows).toEqual([
      expect.objectContaining({
        relationshipId,
        target: expect.objectContaining({ kind }),
        globalState: 'active',
        applicationMode: 'disabled',
        originApplicationId: MENTION_APPLICATION_ID,
      }),
    ]);

    const [row] = await getDb()
      .select({ grantId: followRelationships.createdByGrantId })
      .from(followRelationships)
      .where(eq(followRelationships.id, relationshipId));
    expect(row.grantId).toBeNull();
  });

  it('places a session signed in on Oxy itself in the app whose origin the browser sent', async () => {
    await signIn(ALL_SCOPES);
    const { targetId } = await registerTarget();
    await ensureMention();
    // No authorization row at all: signed in on Oxy (Commons, Accounts).
    signInAs(await newUser(), unique('device-session-'));

    const followed = await request('PUT', `/v2/follows/${targetId}`, undefined, {
      origin: 'https://mention.earth',
    });
    expect(followed.status).toBe(200);
    const { relationshipId } = followed.body.data as { relationshipId: string };
    expect(
      (
        await request(
          'PUT',
          `/v2/follows/${relationshipId}/context`,
          { mode: 'disabled' },
          { origin: 'https://mention.earth' },
        )
      ).status,
    ).toBe(200);

    // In Mention it is off; read from no app at all, the global state stands.
    const inMention = await request('GET', `/v2/follows/${targetId}/status`, undefined, {
      origin: 'https://mention.earth',
    });
    expect(inMention.body.data).toMatchObject({ applicationMode: 'disabled' });
    const nowhere = await request('GET', `/v2/follows/${targetId}/status`);
    expect(nowhere.status).toBe(200);
    expect(nowhere.body.data).toMatchObject({ globalState: 'active', applicationMode: 'inherit' });

    // A per-application change with no application to make it in is a 400, not a 403.
    const noContext = await request('PUT', `/v2/follows/${relationshipId}/context`, {
      mode: 'enabled',
    });
    expect(noContext.status).toBe(400);
  });

  it('lets an own application token (ADR 0058) through without a grant', async () => {
    await ensureMention();
    signInAs(await newUser(), unique('app-token-session-'), {
      hostApplicationId: MENTION_APPLICATION_ID,
    });

    const res = await request('GET', '/v2/me/follows');
    expect(res.status).toBe(200);
  });
});

describe('an Oxy service acting for a person (actingFor, ADR 0066)', () => {
  function asService(authority: 'first_party' | 'external', appId = MENTION_APPLICATION_ID) {
    mockServiceAuthMiddleware.mockImplementation(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = { type: 'service', appId, appName: 'Mention', authority };
        next();
      },
    );
  }

  it('reads the follows Mention declares, and records the use for the person', async () => {
    await ensureMention();
    const userId = await newUser();
    asService('first_party');

    const res = await request('GET', '/v2/me/follows', undefined, {
      authorization: 'Bearer svc-mention',
      'x-oxy-user-id': userId,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ follows: [] });

    const activity = await getDb()
      .select({
        applicationId: firstPartyDelegationActivity.applicationId,
        receiver: firstPartyDelegationActivity.receiver,
        effect: firstPartyDelegationActivity.effect,
      })
      .from(firstPartyDelegationActivity)
      .where(eq(firstPartyDelegationActivity.accountId, userId));
    expect(activity).toEqual([
      { applicationId: MENTION_APPLICATION_ID, receiver: 'oxy:follows', effect: 'read' },
    ]);
  });

  it('refuses what Mention does not declare: a write', async () => {
    await ensureMention();
    const userId = await newUser();
    asService('first_party');

    const res = await request(
      'PUT',
      '/v2/follows/00000000-0000-4000-8000-000000000000',
      {},
      { authorization: 'Bearer svc-mention', 'x-oxy-user-id': userId },
    );
    expect(res.status).toBe(403);
    expect(String(res.body.message)).toMatch(/first_party_capability_not_declared/);
  });

  it('refuses an external service token outright', async () => {
    const userId = await newUser();
    asService('external');

    const res = await request('GET', '/v2/me/follows', undefined, {
      authorization: 'Bearer svc-customer',
      'x-oxy-user-id': userId,
    });
    expect(res.status).toBe(403);
  });
});

describe('a third party keeps the grant model', () => {
  it('is refused without a grant, and says so', async () => {
    const userId = await newUser();
    const [app] = await getDb()
      .insert(applications)
      .values({ name: unique('No grant '), status: 'active', ownerAccountId: userId })
      .returning({ id: applications.id });
    signInAs(userId, unique('isolated-'), { applicationId: app.id });

    const res = await request('GET', '/v2/me/follows');
    expect(res.status).toBe(403);
    expect(String(res.body.message)).toMatch(/not been granted access to your follows/);
  });

  it('is answered with a grant', async () => {
    await signIn(['follows:read']);
    const res = await request('GET', '/v2/me/follows');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ follows: [] });
  });

  it('is not promoted by an own origin: an isolated session stays on its grant', async () => {
    await ensureMention();
    const userId = await newUser();
    const [app] = await getDb()
      .insert(applications)
      .values({ name: unique('Spoofer '), status: 'active', ownerAccountId: userId })
      .returning({ id: applications.id });
    signInAs(userId, unique('isolated-'), { applicationId: app.id });

    const res = await request('GET', '/v2/me/follows', undefined, {
      origin: 'https://mention.earth',
    });
    expect(res.status).toBe(403);
  });

  it('keeps the grant lane for a shared session a third party authorized', async () => {
    const userId = await newUser();
    const [app] = await getDb()
      .insert(applications)
      .values({ name: unique('Legacy '), status: 'active', ownerAccountId: userId })
      .returning({ id: applications.id });
    const sessionId = unique('legacy-shared-');
    await getDb()
      .insert(authSessions)
      .values({
        sessionToken: unique('token-'),
        applicationId: app.id,
        authorizedSessionId: sessionId,
        authorizedUserId: userId,
        status: 'authorized',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
    signInAs(userId, sessionId);

    const res = await request('GET', '/v2/me/follows', undefined, {
      origin: 'https://mention.earth',
    });
    expect(res.status).toBe(403);
    expect(String(res.body.message)).toMatch(/not been granted access to your follows/);
  });
});

describe('scopes gate the operations they name', () => {
  it('refuses a write, by name, when only reads were granted', async () => {
    await signIn(['follows:read', 'follow-targets:register']);
    const { targetId } = await registerTarget();

    const res = await request('PUT', `/v2/follows/${targetId}`);
    expect(res.status).toBe(403);
    // Named, because "this app has not been granted permission to change who
    // you follow" is actionable and a bare 403 is not.
    expect(String(res.body.message ?? res.body.error)).toContain('follows:write');
  });

  it('allows the read that WAS granted', async () => {
    await signIn(['follows:read', 'follow-targets:register']);
    const { targetId } = await registerTarget();

    const res = await request('GET', `/v2/follows/${targetId}/status`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ globalState: 'none', effectiveState: 'not_following' });
  });

  it('refuses registry writes without the registry scope', async () => {
    await signIn(['follows:read', 'follows:write']);
    const res = await request('POST', '/v2/follow-targets/namespaces', { namespace: 'nope' });
    expect(res.status).toBe(403);
    expect(String(res.body.message ?? res.body.error)).toContain('follow-targets:register');
  });
});

describe('following, over the wire', () => {
  it('follows, reports the three states apart, and unfollows', async () => {
    await signIn(ALL_SCOPES);
    const { targetId } = await registerTarget();

    const followed = await request('PUT', `/v2/follows/${targetId}`);
    expect(followed.status).toBe(200);
    const { relationshipId, created } = followed.body.data as {
      relationshipId: string;
      created: boolean;
    };
    expect(created).toBe(true);

    const status = await request('GET', `/v2/follows/${targetId}/status`);
    expect(status.body.data).toMatchObject({
      globalState: 'active',
      applicationMode: 'inherit',
      effectiveState: 'following',
    });

    // Off HERE: still following globally, inactive in effect. The whole reason
    // the status is three fields and not a boolean.
    const disabled = await request('PUT', `/v2/follows/${relationshipId}/context`, {
      mode: 'disabled',
    });
    expect(disabled.status).toBe(200);
    expect((await request('GET', `/v2/follows/${targetId}/status`)).body.data).toMatchObject({
      // Still followed globally. `effectiveState` answers "does this act here",
      // so a client that read it as "does the user follow this" would offer to
      // follow something already followed.
      globalState: 'active',
      applicationMode: 'disabled',
      effectiveState: 'not_following',
    });

    const removed = await request('DELETE', `/v2/follows/${relationshipId}`);
    expect(removed.body.data).toMatchObject({ removed: true });
    expect((await request('GET', `/v2/follows/${targetId}/status`)).body.data).toMatchObject({
      globalState: 'none',
      effectiveState: 'not_following',
    });
  });

  it('is idempotent: following twice returns the same relationship', async () => {
    await signIn(ALL_SCOPES);
    const { targetId } = await registerTarget();

    const first = (await request('PUT', `/v2/follows/${targetId}`)).body.data as {
      relationshipId: string;
      created: boolean;
    };
    const second = (await request('PUT', `/v2/follows/${targetId}`)).body.data as {
      relationshipId: string;
      created: boolean;
    };

    expect(second.relationshipId).toBe(first.relationshipId);
    expect(second.created).toBe(false);
  });

  it('records an expiry for a timed follow, and refuses an unbounded one', async () => {
    await signIn(ALL_SCOPES);
    const { targetId } = await registerTarget();

    const timed = await request('PUT', `/v2/follows/${targetId}`, { expiresIn: 72 * 60 * 60 });
    expect(timed.status).toBe(200);
    // The whole resulting status comes back, so a client stores the answer
    // instead of reconstructing one — and the "for 72 hours" a toast promises
    // is a value the server confirmed rather than one the client assumed.
    expect(typeof (timed.body.data as { status: { expiresAt?: string } }).status.expiresAt).toBe(
      'string',
    );

    const { targetId: other } = await registerTarget();
    // Ten years is indistinguishable from permanent to a user who was told it
    // would end.
    const absurd = await request('PUT', `/v2/follows/${other}`, { expiresIn: 10 * 365 * 86400 });
    expect(absurd.status).toBe(400);
  });

  it('404s a target that does not exist rather than creating one', async () => {
    await signIn(ALL_SCOPES);
    // Following must never mint targets: a typo would become a permanent row
    // that one user follows and nobody else can reach.
    expect((await request('PUT', '/v2/follows/00000000-0000-4000-8000-000000000000')).status).toBe(
      404,
    );
  });

  it('refuses self-follow with 400', async () => {
    const { userId } = await signIn(ALL_SCOPES);
    const target = await request('POST', '/v2/follow-targets', {
      uri: `https://oxy.so/users/${userId}`,
      kind: 'oxy.user',
    });
    expect(target.status).toBe(200);
    const targetId = (target.body.data as { id: string }).id;

    const res = await request('PUT', `/v2/follows/${targetId}`);
    expect(res.status).toBe(400);
    expect(String(res.body.message ?? res.body.error)).toMatch(/yourself/i);
  });
});

describe('the central list', () => {
  it('returns the caller’s own follows, with this application’s mode on each row', async () => {
    const { userId } = await signIn(ALL_SCOPES);
    const { targetId, kind } = await registerTarget();
    await request('PUT', `/v2/follows/${targetId}`);

    const res = await request('GET', '/v2/me/follows');
    expect(res.status).toBe(200);
    const follows = (res.body.data as { follows: Array<Record<string, unknown>> }).follows;
    expect(follows).toHaveLength(1);
    expect(follows[0]).toMatchObject({
      globalState: 'active',
      applicationMode: 'inherit',
      effectiveState: 'following',
      target: { kind },
    });

    // Owner-only by construction: filtered on the capability's user, with no
    // parameter that could name anybody else.
    const rows = await getDb()
      .select({ id: followRelationships.id })
      .from(followRelationships)
      .where(eq(followRelationships.followerUserId, userId));
    expect(rows).toHaveLength(1);
  });

  it('does not show one user another user’s follows', async () => {
    await signIn(ALL_SCOPES);
    const { targetId } = await registerTarget();
    await request('PUT', `/v2/follows/${targetId}`);

    // A second user, a second application, a second grant — everything new.
    await signIn(ALL_SCOPES);
    const res = await request('GET', '/v2/me/follows');
    expect((res.body.data as { follows: unknown[] }).follows).toHaveLength(0);
  });
});

describe('the target of an Oxy topic (POST /v2/follow-targets, kind oxy.topic)', () => {
  const makeTopic = async (slug: string) => {
    await getDb()
      .insert(topics)
      .values({
        name: slug,
        slug,
        displayName: `The ${slug}`,
        type: 'topic',
        source: 'manual',
      });
    return `https://oxy.so/topics/${slug}`;
  };
  const origin = { origin: 'https://mention.earth' };

  it('answers a person signed in to Mention on the web, who can then follow it', async () => {
    await ensureMention();
    // What a web sign-in makes: the shared session, with no authorization row.
    signInAs(await newUser(), unique('web-session-'));
    const uri = await makeTopic(unique('topic-'));

    const first = await request(
      'POST',
      '/v2/follow-targets',
      { uri, kind: 'oxy.topic', metadata: { name: 'Not its name' } },
      origin,
    );
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ uri, kind: 'oxy.topic', created: true });
    const { id } = first.body.data as { id: string };
    // The snapshot is the catalogue's: nothing the caller sends is stored.
    const [stored] = await getDb().select().from(followTargets).where(eq(followTargets.id, id));
    expect(stored.metadataSnapshot).toMatchObject({ name: expect.stringMatching(/^The topic-/) });
    expect(stored.providerApplicationId).toBeNull();

    const again = await request('POST', '/v2/follow-targets', { uri, kind: 'oxy.topic' }, origin);
    expect(again.body.data).toMatchObject({ id, created: false });

    const followed = await request('PUT', `/v2/follows/${id}`, undefined, origin);
    expect(followed.status).toBe(200);
  });

  it('registers only topics that exist, at their own address', async () => {
    await signInToMention();
    const ask = (uri: string) => request('POST', '/v2/follow-targets', { uri, kind: 'oxy.topic' });

    expect((await ask(`https://oxy.so/topics/${unique('missing-')}`)).status).toBe(404);
    for (const uri of ['https://evil.test/topics/music', 'https://oxy.so/topics/%E0%A4%A']) {
      expect((await ask(uri)).status).toBe(400);
    }
  });

  it('opens nothing else: another kind still needs an application', async () => {
    await ensureMention();
    signInAs(await newUser(), unique('web-session-'));

    const res = await request(
      'POST',
      '/v2/follow-targets',
      { uri: unique('https://example.test/things/'), kind: 'rt1.thing' },
      origin,
    );
    expect(res.status).toBe(403);
    const claim = await request(
      'POST',
      '/v2/follow-targets/namespaces',
      { namespace: 'x' },
      origin,
    );
    expect(claim.status).toBe(403);
  });

  it('keeps a third party on its grant and its ownership', async () => {
    const uri = await makeTopic(unique('topic-'));
    await signIn(['follows:read']);
    const missing = await request('POST', '/v2/follow-targets', { uri, kind: 'oxy.topic' });
    expect(missing.status).toBe(403);
    expect(String(missing.body.message ?? missing.body.error)).toContain('follow-targets:register');
  });
});

describe('the registry, over the wire', () => {
  it('does not treat a user OAuth grant as application administration', async () => {
    await signIn(ALL_SCOPES, { ownedByUser: false });

    const res = await request('POST', '/v2/follow-targets/namespaces', {
      namespace: unique('unowned'),
    });

    expect(res.status).toBe(403);
    expect(String(res.body.message ?? res.body.error)).toMatch(/owner or administrator/i);
  });

  it('refuses a namespace another application already holds, as a conflict', async () => {
    await signIn(ALL_SCOPES);
    const ns = unique('rt');
    expect((await request('POST', '/v2/follow-targets/namespaces', { namespace: ns })).status).toBe(
      200,
    );

    await signIn(ALL_SCOPES);
    const res = await request('POST', '/v2/follow-targets/namespaces', { namespace: ns });
    // 409 and not 403: the caller's permissions are fine, the name is somebody
    // else's — a 403 would send them to ask for a scope that would not help.
    expect(res.status).toBe(409);
  });

  it('resolves the same URI to one target across two applications', async () => {
    await signIn(ALL_SCOPES);
    const { kind } = await registerTarget();
    const uri = unique('https://example.test/shared/');
    const first = await request('POST', '/v2/follow-targets', { uri, kind });

    // A different application, registering the same URI under the first app's
    // kind: it does not own the kind, but it does not need to — it is naming a
    // thing, not defining one.
    await signIn(ALL_SCOPES);
    const second = await request('POST', '/v2/follow-targets', { uri, kind });

    expect(second.status).toBe(200);
    expect((second.body.data as { id: string }).id).toBe((first.body.data as { id: string }).id);
    expect((second.body.data as { created: boolean }).created).toBe(false);
  });
});
