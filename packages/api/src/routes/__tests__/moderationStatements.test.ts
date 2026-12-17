/**
 * Statements of reasons (DSA art. 17) and directives, over real `node:http` and
 * a REAL Postgres. Stubbed: the session and the service workload (switchable),
 * the rate limiters and the push.
 *
 *  1. A first-party application writes a statement; the person is told in-app
 *     and by email in the same transaction; a retry is the same statement and a
 *     different body under the same key is a conflict.
 *  2. The statement is immutable in the database.
 *  3. A withheld notice stores the statement and tells nobody until released.
 *  4. Events tell the person; only the writing application may append them.
 *  5. The person reads their own statements and nobody else's.
 *  6. Directives: the feed, the cursor, what is in force, the acknowledgement.
 *  7. The mail outbox worker sends, retries and dead-letters.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { and, eq } from '@oxy.so/db/drizzle';

let mockUser: { _id: string } = { _id: 'nobody' };
const mockServiceApp: { current: Record<string, unknown> | null } = { current: null };
jest.mock('../../middleware/auth', () => ({
  authMiddleware: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { ...mockUser, id: mockUser._id };
    next();
  },
  serviceAuthMiddleware: (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
    req.serviceApp = mockServiceApp.current ?? undefined;
    next();
  },
}));
jest.mock('../../middleware/userOrServiceAuth', () => ({
  userOrServiceAuthMiddleware: (
    req: { user?: unknown; serviceApp?: unknown },
    _res: unknown,
    next: () => void,
  ) => {
    if (mockServiceApp.current) req.serviceApp = mockServiceApp.current;
    else req.user = { ...mockUser, id: mockUser._id };
    next();
  },
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
const mockPush = jest.fn(async () => ({ targeted: 0, accepted: 0 }));
jest.mock('../../services/systemNotificationPush.service', () => ({
  pushSystemNotification: mockPush,
}));

import { statementAppealUrl, statementOfReasonsCreateSchema } from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import {
  applications,
  moderationDirectives,
  moderationMailOutbox,
  notifications,
  statementOfReasonsEvents,
  statementsOfReasons,
  users,
} from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import {
  issueDirective,
  listDirectives,
} from '../../services/legalModeration/moderationDirectives.service';
import {
  runModerationMailBatch,
  moderationMailBackoffMs,
} from '../../services/legalModeration/moderationMail.service';
import {
  createStatement,
  releaseDelayedStatements,
  releaseStatementNotice,
} from '../../services/legalModeration/statementOfReasons.service';
import moderationRouter from '../moderationStatements';

jest.setTimeout(120_000);

let server: http.Server;

interface Answer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: a JSON response read loosely in assertions
  body: any;
}

function send(method: string, path: string, payload?: unknown): Promise<Answer> {
  const address = server.address() as AddressInfo;
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method,
        host: '127.0.0.1',
        port: address.port,
        path,
        headers: body
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, body: raw ? JSON.parse(raw) : {} });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function account(email: string | null = `${randomBytes(5).toString('hex')}@example.com`) {
  const [row] = await getDb()
    .insert(users)
    .values({ color: 'teal', username: `u${randomBytes(5).toString('hex')}`, email })
    .returning({ id: users.id });
  return row.id;
}

async function application(): Promise<string> {
  const id = randomBytes(12).toString('hex');
  await getDb()
    .insert(applications)
    .values({
      id,
      name: `app-${id.slice(0, 6)}`,
      ownerAccountId: await account(),
      type: 'first_party',
    });
  return id;
}

function asApplication(appId: string, authority: 'first_party' | 'external' = 'first_party') {
  mockServiceApp.current = { type: 'service', appId, appName: 'test', authority, scopes: [] };
}

function asPerson(userId: string) {
  mockServiceApp.current = null;
  mockUser = { _id: userId };
}

function body(subjectUserId: string, overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: `key-${randomBytes(6).toString('hex')}`,
    subjectUserId,
    restrictionType: 'content_removed',
    trigger: 'jury_verdict',
    decisionBasis: 'jury',
    detectionAutomated: false,
    decisionAutomated: false,
    ground: { kind: 'terms_violation', code: 'community.harassment', terms: 'Community Rules §3' },
    facts: 'A jury of five reviewers found the post harassed another person.',
    content: {
      entityType: 'post',
      entityId: `post-${randomBytes(4).toString('hex')}`,
      summary: 'Your post “Sunrise”',
    },
    contest: {
      kind: 'jury_appeal',
      handler: 'application',
      reference: { crowdSourceCaseId: 'case-1' },
    },
    sourceType: 'crowdsource_decision',
    sourceId: `dec-${randomBytes(4).toString('hex')}`,
    ...overrides,
  };
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/moderation', moderationRouter);
  app.use(errorHandler);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

beforeEach(() => {
  mockPush.mockClear();
  mockServiceApp.current = null;
});

describe('POST /moderation/statements', () => {
  it('writes the statement and tells the person in-app and by email', async () => {
    const appId = await application();
    const person = await account();
    asApplication(appId);
    const request = body(person);
    const created = await send('POST', '/moderation/statements', request);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      reference: expect.stringMatching(/^SOR-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/),
      contest: {
        kind: 'jury_appeal',
        handler: 'application',
        url: statementAppealUrl(created.body.id),
      },
      delivery: { inApp: true, email: 'queued' },
      replayed: false,
    });

    const [row] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.id, created.body.id));
    expect(row).toMatchObject({
      sourceApplicationId: appId,
      subjectUserId: person,
      restrictionType: 'content_removed',
      decisionBasis: 'jury',
      decisionAutomated: false,
      groundKind: 'terms_violation',
      notice: 'deliver',
    });
    // The out-of-court route and a court are always listed (art. 17(3)(f)).
    expect(row.redress.map((entry) => entry.kind)).toEqual([
      'internal_appeal',
      'out_of_court',
      'court',
    ]);
    expect(row.contest.reference).toEqual({ crowdSourceCaseId: 'case-1' });

    const [notification] = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, row.id));
    expect(notification).toMatchObject({
      recipientId: person,
      actorId: person,
      type: 'system',
      entityType: 'app',
      url: statementAppealUrl(row.id),
    });
    const mail = await getDb()
      .select()
      .from(moderationMailOutbox)
      .where(eq(moderationMailOutbox.subjectRefId, row.id));
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ purpose: 'statement_of_reasons', toUserId: person });
    expect(mail[0].bodyText).toContain(row.reference);
    expect(mail[0].bodyText).toContain(statementAppealUrl(row.id));
  });

  it('answers a retry with the same statement and refuses a different body under the same key', async () => {
    const appId = await application();
    const person = await account();
    asApplication(appId);
    const request = body(person);
    const first = await send('POST', '/moderation/statements', request);
    const again = await send('POST', '/moderation/statements', request);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: first.body.id, replayed: true });
    const other = await send('POST', '/moderation/statements', {
      ...request,
      facts: 'Something else.',
    });
    expect(other.status).toBe(409);
    expect(other.body.code ?? other.body.error).toBe('STATEMENT_IDEMPOTENCY_CONFLICT');
    // The same key from ANOTHER application is another statement.
    asApplication(await application());
    const elsewhere = await send('POST', '/moderation/statements', request);
    expect(elsewhere.status).toBe(201);
    expect(elsewhere.body.id).not.toBe(first.body.id);
    expect(
      await getDb()
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.recipientId, person)),
    ).toHaveLength(2);
  });

  it('refuses what is not a statement, an unknown account and a caller without a workload', async () => {
    const person = await account();
    asApplication(await application());
    expect(
      (await send('POST', '/moderation/statements', { ...body(person), decisionAutomated: true }))
        .status,
    ).toBe(400);
    expect(
      (
        await send('POST', '/moderation/statements', {
          ...body(person),
          restrictionType: 'account_limited',
        })
      ).status,
    ).toBe(400);
    // Only Oxy's own flows carry a counter-notice; the application cannot name a contest URL.
    expect(
      (
        await send('POST', '/moderation/statements', {
          ...body(person),
          contest: { kind: 'counter_notice' },
        })
      ).status,
    ).toBe(400);
    const unknown = await send('POST', '/moderation/statements', body('no-such-user'));
    expect(unknown.status).toBe(404);
    mockServiceApp.current = null;
    expect((await send('POST', '/moderation/statements', body(person))).status).toBe(401);
  });

  it('refuses an external application without the scope', async () => {
    const person = await account();
    asApplication(await application(), 'external');
    expect((await send('POST', '/moderation/statements', body(person))).status).toBe(403);
  });
});

describe('immutability', () => {
  it('refuses to edit or delete a statement, and keeps it when the account goes', async () => {
    const appId = await application();
    const person = await account();
    asApplication(appId);
    const created = await send('POST', '/moderation/statements', body(person));
    const id = created.body.id as string;
    await expect(
      getDb()
        .update(statementsOfReasons)
        .set({ facts: 'rewritten' })
        .where(eq(statementsOfReasons.id, id)),
    ).rejects.toThrow();
    await expect(
      getDb().delete(statementsOfReasons).where(eq(statementsOfReasons.id, id)),
    ).rejects.toThrow();

    // Deleting the account anonymises the statement (the foreign key goes to NULL) and nothing else changes.
    await getDb().delete(users).where(eq(users.id, person));
    const [row] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.id, id));
    expect(row.subjectUserId).toBeNull();
    expect(row.facts).toContain('jury of five');
  });

  it('refuses to edit an event', async () => {
    const appId = await application();
    const person = await account();
    asApplication(appId);
    const created = await send('POST', '/moderation/statements', body(person));
    await send('POST', `/moderation/statements/${created.body.id}/events`, {
      idempotencyKey: 'e1',
      type: 'contest_opened',
    });
    await expect(
      getDb().update(statementOfReasonsEvents).set({ type: 'restriction_lifted' }),
    ).rejects.toThrow();
  });
});

describe('the notice an authority may hold back', () => {
  it('stores a withheld statement, tells nobody, and delivers once on release', async () => {
    const person = await account();
    const created = await createStatement(
      statementOfReasonsCreateSchema.parse(
        body(person, {
          trigger: 'authority_order',
          decisionBasis: 'authority',
          ground: {
            kind: 'illegal_content',
            code: 'authority.dsa_art9',
            legal: 'Order 77 of the Authority',
          },
          contest: { kind: 'authority_redress', handler: 'oxy' },
        }),
      ),
      {
        sourceApplicationId: null,
        authority: { name: 'Authority of Madrid', memberState: 'ES' },
        notice: { mode: 'withheld' },
      },
    );
    expect(created.delivery).toEqual({ inApp: false, email: 'withheld' });
    expect(
      await getDb().select().from(notifications).where(eq(notifications.recipientId, person)),
    ).toHaveLength(0);
    expect(
      await getDb()
        .select()
        .from(moderationMailOutbox)
        .where(eq(moderationMailOutbox.toUserId, person)),
    ).toHaveLength(0);

    // The person does not see it yet…
    asPerson(person);
    expect((await send('GET', `/moderation/statements/${created.id}`)).status).toBe(404);
    expect((await send('GET', '/moderation/statements')).body.statements).toEqual([]);

    // …until it is released; and releasing twice delivers once.
    expect(await releaseStatementNotice(created.id)).toBe(true);
    expect(await releaseStatementNotice(created.id)).toBe(false);
    expect(
      await getDb().select().from(notifications).where(eq(notifications.recipientId, person)),
    ).toHaveLength(1);
    const seen = await send('GET', `/moderation/statements/${created.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.redress.map((entry: { kind: string }) => entry.kind)).toEqual([
      'authority',
      'court',
    ]);
    expect(seen.body.redress[0]).toMatchObject({
      authority: 'Authority of Madrid',
      memberState: 'ES',
    });
    expect(seen.body.contest).toMatchObject({
      kind: 'authority_redress',
      url: null,
      appealable: false,
    });
  });

  it('releases a delayed statement when its time comes', async () => {
    const person = await account();
    const deliverAfter = new Date(Date.now() + 60_000);
    const created = await createStatement(
      statementOfReasonsCreateSchema.parse(
        body(person, {
          trigger: 'authority_order',
          decisionBasis: 'authority',
          ground: { kind: 'illegal_content', code: 'authority.dsa_art9', legal: 'Order 78' },
          contest: { kind: 'authority_redress', handler: 'oxy' },
        }),
      ),
      {
        sourceApplicationId: null,
        authority: { name: 'Authority', memberState: 'FR' },
        notice: { mode: 'delayed', deliverAfter },
      },
    );
    expect(await releaseDelayedStatements(new Date())).toBe(0);
    expect(
      await releaseDelayedStatements(new Date(deliverAfter.getTime() + 1)),
    ).toBeGreaterThanOrEqual(1);
    expect(
      await getDb().select().from(notifications).where(eq(notifications.entityId, created.id)),
    ).toHaveLength(1);
  });
});

describe('events and reads', () => {
  it('lets only the writing application append events, and tells the person', async () => {
    const appId = await application();
    const person = await account();
    asApplication(appId);
    const created = await send('POST', '/moderation/statements', body(person));
    const path = `/moderation/statements/${created.body.id}/events`;

    expect(
      (await send('POST', path, { idempotencyKey: 'x', type: 'contest_decided' })).status,
    ).toBe(400);
    const decided = await send('POST', path, {
      idempotencyKey: 'decided-1',
      type: 'contest_decided',
      data: { outcome: 'overturned', factsSummary: 'The jury found no harassment.' },
    });
    expect(decided.status).toBe(201);
    expect(
      (
        await send('POST', path, {
          idempotencyKey: 'decided-1',
          type: 'contest_decided',
          data: { outcome: 'overturned' },
        })
      ).status,
    ).toBe(200);
    const mail = await getDb()
      .select()
      .from(moderationMailOutbox)
      .where(
        and(
          eq(moderationMailOutbox.subjectRefId, created.body.id),
          eq(moderationMailOutbox.purpose, 'statement_event'),
        ),
      );
    expect(mail).toHaveLength(1);
    expect(mail[0].bodyText).toContain('overturned');

    asApplication(await application());
    expect(
      (await send('POST', path, { idempotencyKey: 'y', type: 'restriction_lifted' })).status,
    ).toBe(404);
  });

  it('shows a person their statements and nobody else’s', async () => {
    const appId = await application();
    const person = await account();
    const stranger = await account();
    asApplication(appId);
    const first = await send('POST', '/moderation/statements', body(person));
    const second = await send('POST', '/moderation/statements', body(person));
    await send('POST', '/moderation/statements', body(stranger));

    asPerson(person);
    const list = await send('GET', '/moderation/statements?limit=1');
    expect(list.body.statements).toHaveLength(1);
    expect(list.body.statements[0].id).toBe(second.body.id);
    expect(list.body.nextCursor).toEqual(expect.any(String));
    const next = await send('GET', `/moderation/statements?limit=1&cursor=${list.body.nextCursor}`);
    expect(next.body.statements[0].id).toBe(first.body.id);

    const own = await send('GET', `/moderation/statements/${first.body.id}`);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({
      decisionBasis: 'jury',
      decisionAutomated: false,
      contest: { kind: 'jury_appeal', handler: 'application', reference: null },
    });
    asPerson(stranger);
    expect((await send('GET', `/moderation/statements/${first.body.id}`)).status).toBe(404);

    // The writing application also gets the contest reference it stored.
    asApplication(appId);
    const written = await send('GET', `/moderation/statements/${first.body.id}`);
    expect(written.body.contest.reference).toEqual({ crowdSourceCaseId: 'case-1' });
    asApplication(await application());
    expect((await send('GET', `/moderation/statements/${first.body.id}`)).status).toBe(404);
  });
});

describe('directives', () => {
  async function issue(appId: string, input: Partial<Parameters<typeof issueDirective>[1]> = {}) {
    return getDb().transaction((tx) =>
      issueDirective(tx, {
        applicationId: appId,
        action: 'restrict',
        entityType: 'post',
        entityId: `post-${randomBytes(4).toString('hex')}`,
        sourceType: 'test_source',
        sourceId: 'claim-1',
        ...input,
      }),
    );
  }

  it('feeds an application its own directives from a cursor, and what is in force', async () => {
    const appId = await application();
    const other = await application();
    const first = await issue(appId);
    const second = await issue(appId, { action: 'geo_restrict', scopeCountries: ['DE', 'FR'] });
    await issue(other);
    const undone = await issue(appId, { entityId: 'post-undone' });
    await getDb().transaction((tx) =>
      issueDirective(tx, {
        applicationId: appId,
        action: 'restore',
        entityType: 'post',
        entityId: 'post-undone',
        supersedesId: undone.id,
        sourceType: 'test_source',
        sourceId: 'claim-1',
      }),
    );

    asApplication(appId);
    const all = await send('GET', '/moderation/directives?limit=2');
    expect(all.body.directives.map((d: { id: string }) => d.id)).toEqual([first.id, second.id]);
    expect(all.body.directives[1]).toMatchObject({
      action: 'geo_restrict',
      scopeCountries: ['DE', 'FR'],
    });
    const rest = await send('GET', `/moderation/directives?after=${all.body.nextCursor}`);
    expect(rest.body.directives).toHaveLength(2);
    const inForce = await send('GET', '/moderation/directives?active=true');
    expect(inForce.body.directives.map((d: { id: string }) => d.id)).toEqual([first.id, second.id]);
    expect((await listDirectives(other, { limit: 10 })).directives).toHaveLength(1);
  });

  it('records an acknowledgement once, for the application it was addressed to', async () => {
    const appId = await application();
    const directive = await issue(appId);
    asApplication(await application());
    expect(
      (await send('POST', `/moderation/directives/${directive.id}/ack`, { outcome: 'applied' }))
        .status,
    ).toBe(404);
    asApplication(appId);
    const ack = { outcome: 'applied', author: { userId: 'author-1' }, files: [{ fileId: 'f1' }] };
    expect((await send('POST', `/moderation/directives/${directive.id}/ack`, ack)).status).toBe(
      200,
    );
    expect(
      (await send('POST', `/moderation/directives/${directive.id}/ack`, { outcome: 'already' }))
        .status,
    ).toBe(200);
    const [row] = await getDb()
      .select()
      .from(moderationDirectives)
      .where(eq(moderationDirectives.id, directive.id));
    expect(row.ack).toMatchObject({
      outcome: 'applied',
      authorUserId: 'author-1',
      fileIds: ['f1'],
    });
    await expect(
      getDb()
        .update(moderationDirectives)
        .set({ entityId: 'elsewhere' })
        .where(eq(moderationDirectives.id, directive.id)),
    ).rejects.toThrow();
  });
});

/**
 * Batches until nothing is claimable. Every other test file in this worker's database leaves due mail behind, and
 * a batch takes the oldest rows first, so a single batch is not guaranteed to reach the row under test.
 */
async function drainMailOutbox(
  ownerId: string,
  send: (message: { to: string; subject: string }) => Promise<void>,
) {
  const total = { claimed: 0, sent: 0, failed: 0 };
  for (let batch = 0; batch < 100; batch += 1) {
    const result = await runModerationMailBatch({ ownerId, send, batchSize: 100 });
    total.claimed += result.claimed;
    total.sent += result.sent;
    total.failed += result.failed;
    if (result.claimed === 0) break;
  }
  return total;
}

describe('the mail outbox worker', () => {
  it('sends a due email, retries a failure with backoff and dead-letters an address that is not there', async () => {
    const withMail = await account();
    const withoutMail = await account(null);
    asApplication(await application());
    const a = await send('POST', '/moderation/statements', body(withMail));
    const b = await send('POST', '/moderation/statements', body(withoutMail));
    expect(b.body.delivery).toEqual({ inApp: true, email: 'no_address' });

    const sent: { to: string; subject: string }[] = [];
    const ok = await drainMailOutbox('worker-1', async (message) => {
      sent.push(message);
    });
    expect(ok.sent).toBeGreaterThanOrEqual(1);
    const mail = sent.find((message) => message.subject.includes('removed'));
    expect(mail).toBeDefined();
    const [row] = await getDb()
      .select()
      .from(moderationMailOutbox)
      .where(eq(moderationMailOutbox.subjectRefId, a.body.id));
    expect(row.sentAt).not.toBeNull();

    // A failing mailer: the row stays, with a backoff.
    asApplication(await application());
    const c = await send('POST', '/moderation/statements', body(await account()));
    const failed = await drainMailOutbox('worker-2', async () => {
      throw new Error('smtp down');
    });
    expect(failed.failed).toBeGreaterThanOrEqual(1);
    const [pending] = await getDb()
      .select()
      .from(moderationMailOutbox)
      .where(eq(moderationMailOutbox.subjectRefId, c.body.id));
    expect(pending).toMatchObject({
      sentAt: null,
      failedAt: null,
      attempts: 1,
      lastError: 'smtp down',
    });
    expect(pending.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(moderationMailBackoffMs(1)).toBe(60_000);
    expect(moderationMailBackoffMs(30)).toBe(6 * 60 * 60 * 1000);
  });
});
