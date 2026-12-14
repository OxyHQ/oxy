/**
 * Statements per request, and how many run one after another, on the routes
 * first-party backends (Mention above all) call on every page: the service-token
 * check every service request pays, `POST /users/by-ids`, `GET /users/:userId`
 * and `GET /profiles/username/:username`.
 *
 * Why it is pinned: oxy-api's database is remote (PlanetScale, 2026-11-28), and
 * every SERIAL round trip costs the network latency between the task and the
 * primary. The counts below are the budget; a change that adds a serial round
 * trip to one of these paths fails here instead of in the ALB p50.
 *
 * Everything is real: the middleware, the routers, the live service-principal
 * re-read and Postgres. `STATEMENT_BENCH_ITERATIONS=<n>` also times n requests
 * per route, server side, and `STATEMENT_BENCH_REPORT=<file>` writes counts,
 * p50/p95 and the normalised bodies (local, so the network cost is not in the
 * times; the serial round-trip count is what carries it to production).
 */
// The per-task authority caches as production runs them (jest defaults them to
// off): the budget is what a busy task pays, not a cold one.
process.env.OXY_AUTHORITY_CACHE_TTL_MS = process.env.STATEMENT_BENCH_AUTHORITY_TTL_MS ?? '5000';
jest.mock('jsonwebtoken', () => jest.requireActual('jsonwebtoken'));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import {
  applications,
  externalIdentities,
  externalIdentityActors,
  userFollows,
  userLinkedAccounts,
  users,
} from '../../db/schema';
import { bindWorkloadIdentity } from '../../services/workloadIdentityBinding.service';
import { mintServiceToken } from '../../services/serviceTokenMint.service';
import { serviceAuthMiddleware, type ServiceAuthRequest } from '../../middleware/auth';
import { errorHandler } from '../../middleware/errorHandler';
import usersRouter from '../users';
import profilesRouter from '../profiles';
import {
  describeStatement,
  installStatementRecorder,
  recordStatements,
  serialRoundTrips,
} from '../../../test-support/statementRecorder';

const server = express();
/** Server-side time of the last request, request in to response finished: no client or socket setup in it. */
let lastHandlerMs = 0;
server.use((_req, res, next) => {
  const started = performance.now();
  res.on('finish', () => {
    lastHandlerMs = performance.now() - started;
  });
  next();
});
server.use(express.json());
server.get('/probe', serviceAuthMiddleware, (req: ServiceAuthRequest, res) =>
  res.json({ appId: req.serviceApp?.appId }),
);
server.use('/users', usersRouter);
server.use('/profiles', profilesRouter);
server.use(errorHandler);

let token = '';
let targetIds: string[] = [];
let targetUsername = '';
let federatedHandle = '';
let suffix = '';

beforeAll(async () => {
  await connectPostgres();
  installStatementRecorder();
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning();
  const [app] = await getDb()
    .insert(applications)
    .values({
      name: 'Statement budget test',
      ownerAccountId: owner.id,
      status: 'active',
      isOfficial: true,
    })
    .returning();
  const { binding } = await bindWorkloadIdentity({
    applicationId: app.id,
    subject: `arn:aws:iam::237343248947:role/test-statements-${randomUUID()}`,
    environment: 'development',
    actor: { isPlatformStaff: true, describedAs: 'test' },
  });
  // A second binding on the same application: production applications carry
  // ~1.5 on average, and the handle lookup must pick the right one.
  await bindWorkloadIdentity({
    applicationId: app.id,
    subject: `arn:aws:iam::237343248947:role/test-statements-other-${randomUUID()}`,
    environment: 'development',
    actor: { isPlatformStaff: true, describedAs: 'test' },
  });
  token = mintServiceToken({
    appId: app.id,
    appName: app.name,
    credentialId: binding.attestationId,
    ownerAccountId: owner.id,
    environment: 'development',
    tier: 'internal',
    authority: 'first_party',
  });
  suffix = randomUUID().slice(0, 8);
  const targets = await getDb()
    .insert(users)
    .values(
      Array.from({ length: 20 }, (_, index) => ({
        username: `stmt${suffix}${index}`,
        nameDisplay: `Statement ${index}`,
        color: 'teal',
      })),
    )
    .returning({ id: users.id, username: users.username });
  targetIds = targets.map((target) => target.id);
  targetUsername = targets[0].username ?? '';
  await getDb()
    .insert(userFollows)
    .values(
      targets.slice(1).map((target) => ({ followerId: target.id, followedId: targetIds[0] })),
    );
  // Federated accounts, the ones Mention resolves by handle all day: a user row,
  // its external identity and actor, the way federation registers them.
  for (let index = 0; index < 5; index += 1) {
    const acct = `fed${suffix}${index}@mastodon.social`;
    const actorUri = `https://mastodon.social/users/fed${suffix}${index}`;
    const [user] = await getDb()
      .insert(users)
      .values({
        username: acct,
        type: 'federated',
        federationActorUri: actorUri,
        federationDomain: 'mastodon.social',
        nameDisplay: `Federated ${index}`,
        color: 'teal',
      })
      .returning({ id: users.id });
    await getDb()
      .insert(externalIdentities)
      .values({ canonicalAcct: acct, userId: user.id, network: 'mastodon.social' });
    await getDb()
      .insert(externalIdentityActors)
      .values({ actorUri, canonicalAcct: acct, transportAcct: acct, protocol: 'activitypub' });
    targetIds.push(user.id);
    if (index === 0) federatedHandle = acct;
  }
  await getDb()
    .insert(userLinkedAccounts)
    .values({
      userId: targetIds[0],
      network: 'activitypub',
      actorUri: `https://mastodon.social/users/linked${suffix}`,
      accountKey: `https://mastodon.social/users/linked${suffix}`,
      handle: `linked${suffix}`,
      host: 'mastodon.social',
      verifiedAt: new Date(),
    });
});
afterAll(closePostgres);

interface RouteCase {
  readonly name: string;
  readonly send: () => request.Test;
  /** Budget: at most this many statements, at most this many of them serial. */
  readonly statements: number;
  readonly serial: number;
}

const cases: RouteCase[] = [
  {
    name: 'service token check (GET /probe)',
    send: () => request(server).get('/probe').auth(token, { type: 'bearer' }),
    // Was 2 and 2: the binding's candidates, then its liveness.
    statements: 1,
    serial: 1,
  },
  {
    name: 'POST /users/by-ids (25 ids, 5 federated)',
    send: () =>
      request(server)
        .post('/users/by-ids')
        .auth(token, { type: 'bearer' })
        .send({ ids: targetIds }),
    // Was 5 and 5. +1 statement: the calling application's profile overrides of the ids
    // (`callerAppProfileOverlays`), issued in parallel with the users, so `serial` is unchanged.
    statements: 5,
    serial: 3,
  },
  {
    name: 'GET /users/:userId',
    send: () => request(server).get(`/users/${targetIds[0]}`).auth(token, { type: 'bearer' }),
    // Was 12 and 11. +1 statement: the calling application's profile override, in parallel (see above).
    statements: 9,
    serial: 4,
  },
  {
    name: 'GET /profiles/username/:username',
    send: () =>
      request(server).get(`/profiles/username/${targetUsername}`).auth(token, { type: 'bearer' }),
    // Was 9 and 9. +1 statement: the calling application's profile override (OxyHQ/oxy#2602),
    // a primary-key lookup issued in parallel with the other reads, so `serial` is unchanged.
    statements: 7,
    serial: 5,
  },
  {
    name: 'GET /profiles/username/:handle (federated)',
    send: () =>
      request(server).get(`/profiles/username/${federatedHandle}`).auth(token, { type: 'bearer' }),
    // Was 10 and 10. +1: the calling application's profile override, in parallel (see above).
    statements: 9,
    serial: 7,
  },
];

/**
 * The response with this run's random ids, handles and timestamps replaced by
 * stable placeholders, so a report from before a change and one from after it
 * can be compared byte for byte.
 */
function normalized(body: unknown): unknown {
  let text = JSON.stringify(body);
  targetIds.forEach((id, index) => {
    text = text.split(id).join(`<target ${index}>`);
  });
  text = text.split(suffix).join('<run>');
  text = text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<time>');
  text = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>');
  const parsed = JSON.parse(text);
  // `by-ids` is documented unordered: compare it as a set.
  if (Array.isArray(parsed?.data))
    parsed.data.sort((a: { id?: string }, b: { id?: string }) =>
      String(a.id).localeCompare(String(b.id)),
    );
  return parsed;
}

const iterations = Number(process.env.STATEMENT_BENCH_ITERATIONS ?? 0);
const report: Record<string, unknown> = {};

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

for (const route of cases) {
  it(
    `${route.name} stays within its statement budget`,
    async () => {
      // Warm the per-task authority caches the way a busy task has them.
      expect((await route.send()).status).toBe(200);
      const { result, recording } = await recordStatements(() => route.send());
      expect(result.status).toBe(200);
      const serial = serialRoundTrips(recording);
      report[route.name] = {
        statements: recording.statements.length,
        serial,
        shapes: recording.statements.map((s) => describeStatement(s.text)),
        body: normalized(result.body),
      };
      if (iterations > 0) {
        const times: number[] = [];
        for (let index = 0; index < iterations; index += 1) {
          await route.send();
          times.push(lastHandlerMs);
        }
        times.sort((a, b) => a - b);
        Object.assign(report[route.name] as object, {
          p50: Number(percentile(times, 50).toFixed(2)),
          p95: Number(percentile(times, 95).toFixed(2)),
        });
      }
      expect(recording.statements.length).toBeLessThanOrEqual(route.statements);
      expect(serial).toBeLessThanOrEqual(route.serial);
    },
    iterations > 0 ? 600_000 : undefined,
  );
}

afterAll(() => {
  if (process.env.STATEMENT_BENCH_REPORT) {
    writeFileSync(process.env.STATEMENT_BENCH_REPORT, JSON.stringify(report, null, 2));
  }
});
