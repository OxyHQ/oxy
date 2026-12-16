/**
 * `DELETE /users/me` and the organizations the person solely owns
 * (OxyHQ/oxy#2602, point 6), through the real router against a REAL Postgres.
 *
 * What is held here: deleting a person is never blocked by an organization; the
 * person's decisions (`organizations` in the body) are honoured; an organization
 * they do not decide about is handed to its best member or closed, in the SAME
 * transaction as the deletion, so no path leaves an organization with no active
 * owner; an impossible decision is a 400 before anything is destroyed; and
 * `GET /users/me/deletion-check` lists only the organizations that need a
 * decision, with nothing a co-member cannot already see.
 *
 * Stubbed exactly like `usersDeleteAccountEvent.test.ts`: the proof of who is
 * asking, and the destructive side systems that have their own tests.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, sql } from '@oxy.so/db/drizzle';
import { uuidv7 } from '@oxy.so/db';

let currentUserId: string | undefined;

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
    if (currentUserId) req.user = { id: currentUserId };
    next();
  },
  serviceAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../services/signature.service', () => ({
  __esModule: true,
  default: { verifySignature: () => true, isTimestampFresh: () => true },
}));
jest.mock('../../services/email.service', () => ({
  emailService: { deleteAllUserData: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/session.service', () => ({
  __esModule: true,
  default: { deactivateAllUserSessions: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/deviceSession.service', () => ({
  __esModule: true,
  default: { purgeAccountFromAllDevices: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/user.service', () => ({
  userService: { purgeUserSocialGraph: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/federation.service', () => ({
  federationService: { scheduleAvatarRefresh: jest.fn() },
  isOwnFederationDomain: jest.fn(),
}));
jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: { ensureOwnedAssetPublic: jest.fn().mockResolvedValue(undefined) },
  s3Service: {},
}));
jest.mock('../../utils/graphCache', () => ({
  __esModule: true,
  default: { get: jest.fn(), set: jest.fn(), invalidate: jest.fn() },
}));
jest.mock('../../utils/userCache', () => ({
  __esModule: true,
  default: { invalidate: jest.fn() },
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { accountEvents } from '../../db/schema/accountEvents';
import { accountMembers } from '../../db/schema/accountMembers';
import { applications } from '../../db/schema/applications';
import { inferenceProviderConnections } from '../../db/schema/inferenceProviderConnections';
import { inferenceProviders } from '../../db/schema/inferenceProviders';
import { organizationProfiles } from '../../db/schema/organizationProfiles';
import { users } from '../../db/schema/users';
import { wallets } from '../../db/schema/wallets';
import { errorHandler } from '../../middleware/errorHandler';
import { accountService } from '../../services/account.service';
import usersRouter from '../users';

jest.setTimeout(60_000);

let server: http.Server;

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/users', usersRouter);
  app.use(errorHandler);
  server = app.listen(0);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

beforeEach(() => {
  currentUserId = undefined;
});

interface CallResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: {
    data?: Record<string, unknown> & {
      ownedOrganizations?: Array<{
        accountId: string;
        kind: string;
        displayName: string | null;
        otherOwners: number;
        otherMembers: number;
        transferCandidates: Array<{ userId: string; displayName: string | null; role: string }>;
      }>;
      organizations?: Array<{ accountId: string; outcome: string; toUserId?: string }>;
    };
    error?: string;
  };
}

async function call(method: string, path: string, body?: unknown): Promise<CallResult> {
  const address = server.address() as AddressInfo;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path,
        method,
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: data ? JSON.parse(data) : {},
          }),
        );
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const tag = () => randomUUID().slice(0, 8);

interface Person {
  id: string;
  username: string;
}

/** A Commons-key person (their deletion is the signed one the test harness accepts). */
async function seedPerson(label: string, name?: { first: string; last: string }): Promise<Person> {
  const suffix = tag();
  const [person] = await getDb()
    .insert(users)
    .values({
      username: `${label}-${suffix}`,
      email: `${label}-${suffix}@example.test`,
      publicKey: `02${randomBytes(32).toString('hex')}`,
      nameFirst: name?.first,
      nameLast: name?.last,
    })
    .returning({ id: users.id, username: users.username });
  return { id: person.id, username: person.username ?? '' };
}

async function seedOrg(
  owner: Person,
  members: ReadonlyArray<{
    person: Person;
    role: 'admin' | 'editor' | 'viewer';
    joinedDaysAgo: number;
  }> = [],
  options: { kind?: 'organization' | 'project'; nameDisplay?: string } = {},
) {
  const suffix = tag();
  const kind = options.kind ?? 'organization';
  // An organization needs its directory profile in the same transaction.
  const org = await getDb().transaction(async (tx) => {
    const [created] = await tx
      .insert(users)
      .values({
        username: `org-${suffix}`,
        kind,
        nameDisplay: options.nameDisplay ?? `Org ${suffix}`,
        parentAccountId: owner.id,
        rootAccountId: owner.id,
      })
      .returning({ id: users.id });
    if (kind === 'organization') {
      await tx.insert(organizationProfiles).values({
        accountId: created.id,
        claimStatus: 'claimed',
        legalName: `Legal Name ${suffix}`,
      });
    }
    return created;
  });
  await getDb().insert(accountMembers).values({
    accountId: org.id,
    memberUserId: owner.id,
    role: 'owner',
    status: 'active',
    joinedAt: new Date(),
  });
  for (const member of members) {
    await getDb()
      .insert(accountMembers)
      .values({
        accountId: org.id,
        memberUserId: member.person.id,
        role: member.role,
        status: 'active',
        joinedAt: new Date(Date.now() - member.joinedDaysAgo * 86_400_000),
      });
  }
  return org.id;
}

function deleteBody(person: Person, organizations?: unknown) {
  return {
    signature: 'ab'.repeat(64),
    timestamp: Date.now(),
    confirmText: person.username,
    ...(organizations === undefined ? {} : { organizations }),
  };
}

async function activeOwners(accountId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ id: accountMembers.memberUserId })
    .from(accountMembers)
    .where(
      and(
        eq(accountMembers.accountId, accountId),
        eq(accountMembers.role, 'owner'),
        eq(accountMembers.status, 'active'),
      ),
    );
  return rows.map((row) => row.id);
}

async function accountStatus(accountId: string) {
  const [row] = await getDb()
    .select({ status: users.accountStatus })
    .from(users)
    .where(eq(users.id, accountId));
  return row?.status;
}

async function personExists(person: Person): Promise<boolean> {
  const rows = await getDb().select({ id: users.id }).from(users).where(eq(users.id, person.id));
  return rows.length > 0;
}

/** The invariant: an organization has an active owner (of a live person) or it is gone/archived. */
async function expectNeverOwnerless(accountId: string) {
  const status = await accountStatus(accountId);
  if (status === undefined || status === 'archived') return;
  const owners = await activeOwners(accountId);
  expect(owners.length).toBeGreaterThanOrEqual(1);
  for (const ownerId of owners) {
    const [owner] = await getDb()
      .select({ status: users.accountStatus })
      .from(users)
      .where(eq(users.id, ownerId));
    expect(owner?.status).toBe('active');
  }
}

async function deletedEventsFor(accountId: string) {
  return getDb()
    .select({ type: accountEvents.type, retained: accountEvents.retained })
    .from(accountEvents)
    .where(and(eq(accountEvents.userId, accountId), eq(accountEvents.type, 'account.deleted')));
}

describe('GET /users/me/deletion-check', () => {
  it('lists only the accounts the caller alone owns, with only safe fields, never cached', async () => {
    const leaving = await seedPerson('leaving', { first: 'Secret', last: 'Surname' });
    const second = await seedPerson('second');
    const third = await seedPerson('third');
    const admin = await seedPerson('admin');
    const veteran = await seedPerson('veteran');

    // Sole owner, two members: the admin outranks the longer-standing editor.
    const sole = await seedOrg(
      leaving,
      [
        { person: veteran, role: 'editor', joinedDaysAgo: 400 },
        { person: admin, role: 'admin', joinedDaysAgo: 10 },
      ],
      { nameDisplay: 'Acme Public' },
    );
    // Another active owner: nothing to decide.
    const shared = await seedOrg(leaving, [{ person: second, role: 'admin', joinedDaysAgo: 5 }]);
    await getDb()
      .update(accountMembers)
      .set({ role: 'owner' })
      .where(and(eq(accountMembers.accountId, shared), eq(accountMembers.memberUserId, second.id)));
    // Owned by someone else; the caller is only a member.
    const others = await seedOrg(third, [{ person: leaving, role: 'admin', joinedDaysAgo: 1 }]);
    // No other member at all.
    const alone = await seedOrg(leaving, [], { kind: 'project' });

    currentUserId = leaving.id;
    const response = await call('GET', '/users/me/deletion-check');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');

    const listed = response.body.data?.ownedOrganizations ?? [];
    expect(listed.map((entry) => entry.accountId).sort()).toEqual([sole, alone].sort());
    expect(listed.map((entry) => entry.accountId)).not.toContain(shared);
    expect(listed.map((entry) => entry.accountId)).not.toContain(others);

    const soleEntry = listed.find((entry) => entry.accountId === sole);
    expect(soleEntry).toEqual({
      accountId: sole,
      kind: 'organization',
      displayName: 'Acme Public',
      otherOwners: 0,
      otherMembers: 2,
      transferCandidates: [
        { userId: admin.id, displayName: admin.username, role: 'admin' },
        { userId: veteran.id, displayName: veteran.username, role: 'editor' },
      ],
    });
    const aloneEntry = listed.find((entry) => entry.accountId === alone);
    expect(aloneEntry).toMatchObject({ kind: 'project', otherMembers: 0, transferCandidates: [] });

    // Nothing the caller could not already see as a co-member: no legal name, no email.
    const raw = JSON.stringify(response.body);
    expect(raw).not.toContain('Legal');
    expect(raw).not.toContain('@example.test');
    expect(raw).not.toContain('Secret');
  });

  it('is empty for a person who owns nothing, and refuses an anonymous caller', async () => {
    const nobody = await seedPerson('nobody');
    currentUserId = nobody.id;
    const response = await call('GET', '/users/me/deletion-check');
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ ownedOrganizations: [] });

    currentUserId = undefined;
    expect((await call('GET', '/users/me/deletion-check')).status).toBe(401);
  });

  it('caps the candidates at 20 and still counts every member', async () => {
    const leaving = await seedPerson('leaving');
    const members = await Promise.all(
      Array.from({ length: 22 }, (_, index) => seedPerson(`m${index}`)),
    );
    await seedOrg(
      leaving,
      members.map((person, index) => ({ person, role: 'viewer' as const, joinedDaysAgo: index })),
    );
    currentUserId = leaving.id;
    const entry = (await call('GET', '/users/me/deletion-check')).body.data
      ?.ownedOrganizations?.[0];
    expect(entry?.otherMembers).toBe(22);
    expect(entry?.transferCandidates).toHaveLength(20);
    // The longest standing is first (joined 21 days ago).
    expect(entry?.transferCandidates[0]?.userId).toBe(members[21]?.id);
  });
});

describe('DELETE /users/me with organizations the person solely owns', () => {
  it('hands an organization with members to its best member by default (admin first)', async () => {
    const leaving = await seedPerson('leaving');
    const admin = await seedPerson('admin');
    const veteran = await seedPerson('veteran');
    const org = await seedOrg(leaving, [
      { person: veteran, role: 'editor', joinedDaysAgo: 400 },
      { person: admin, role: 'admin', joinedDaysAgo: 10 },
    ]);
    currentUserId = leaving.id;

    const response = await call('DELETE', '/users/me', deleteBody(leaving));
    expect(response.status).toBe(200);
    expect(response.body.data?.organizations).toEqual([
      { accountId: org, outcome: 'transferred', toUserId: admin.id },
    ]);
    expect(await personExists(leaving)).toBe(false);
    expect(await activeOwners(org)).toEqual([admin.id]);
    expect(await accountStatus(org)).toBe('active');
    // The remaining members keep working: the veteran is still an active editor.
    const [stillMember] = await getDb()
      .select({ role: accountMembers.role, status: accountMembers.status })
      .from(accountMembers)
      .where(and(eq(accountMembers.accountId, org), eq(accountMembers.memberUserId, veteran.id)));
    expect(stillMember).toEqual({ role: 'editor', status: 'active' });
    // The org is not announced as deleted; the person is, exactly once.
    expect(await deletedEventsFor(org)).toHaveLength(0);
    expect(await deletedEventsFor(leaving.id)).toHaveLength(1);
    await expectNeverOwnerless(org);
  });

  it('falls back to the longest-standing member when there is no admin', async () => {
    const leaving = await seedPerson('leaving');
    const newer = await seedPerson('newer');
    const older = await seedPerson('older');
    const org = await seedOrg(leaving, [
      { person: newer, role: 'viewer', joinedDaysAgo: 2 },
      { person: older, role: 'editor', joinedDaysAgo: 90 },
    ]);
    currentUserId = leaving.id;
    expect((await call('DELETE', '/users/me', deleteBody(leaving))).status).toBe(200);
    expect(await activeOwners(org)).toEqual([older.id]);
  });

  it('closes an organization nobody else belongs to, announcing it once', async () => {
    const leaving = await seedPerson('leaving');
    const org = await seedOrg(leaving);
    const [application] = await getDb()
      .insert(applications)
      .values({ name: `Org app ${tag()}`, ownerAccountId: org })
      .returning({ id: applications.id });
    currentUserId = leaving.id;

    const response = await call('DELETE', '/users/me', deleteBody(leaving));
    expect(response.status).toBe(200);
    expect(response.body.data?.organizations).toEqual([{ accountId: org, outcome: 'closed' }]);
    expect(await personExists(leaving)).toBe(false);
    expect(await accountStatus(org)).toBe('archived');
    expect(await deletedEventsFor(org)).toEqual([{ type: 'account.deleted', retained: true }]);
    expect(await deletedEventsFor(leaving.id)).toHaveLength(1);
    const [app] = await getDb()
      .select({ status: applications.status })
      .from(applications)
      .where(eq(applications.id, application.id));
    expect(app?.status).toBe('deleted');
    await expectNeverOwnerless(org);
  });

  it('honours an explicit transfer to a chosen member', async () => {
    const leaving = await seedPerson('leaving');
    const admin = await seedPerson('admin');
    const chosen = await seedPerson('chosen');
    const org = await seedOrg(leaving, [
      { person: admin, role: 'admin', joinedDaysAgo: 100 },
      { person: chosen, role: 'viewer', joinedDaysAgo: 1 },
    ]);
    currentUserId = leaving.id;

    const response = await call(
      'DELETE',
      '/users/me',
      deleteBody(leaving, { [org]: { action: 'transfer', toUserId: chosen.id } }),
    );
    expect(response.status).toBe(200);
    expect(response.body.data?.organizations).toEqual([
      { accountId: org, outcome: 'transferred', toUserId: chosen.id },
    ]);
    expect(await activeOwners(org)).toEqual([chosen.id]);
    await expectNeverOwnerless(org);
  });

  it('closes an organization with members when the person says delete', async () => {
    const leaving = await seedPerson('leaving');
    const admin = await seedPerson('admin');
    const org = await seedOrg(leaving, [{ person: admin, role: 'admin', joinedDaysAgo: 3 }]);
    currentUserId = leaving.id;

    const response = await call(
      'DELETE',
      '/users/me',
      deleteBody(leaving, { [org]: { action: 'delete' } }),
    );
    expect(response.status).toBe(200);
    expect(response.body.data?.organizations).toEqual([{ accountId: org, outcome: 'closed' }]);
    expect(await accountStatus(org)).toBe('archived');
    expect(await deletedEventsFor(org)).toHaveLength(1);
    expect(await personExists(leaving)).toBe(false);
    await expectNeverOwnerless(org);
  });

  it('rejects a transfer to a non-member with a 400 and deletes nothing; the retry works', async () => {
    const leaving = await seedPerson('leaving');
    const member = await seedPerson('member');
    const stranger = await seedPerson('stranger');
    const org = await seedOrg(leaving, [{ person: member, role: 'editor', joinedDaysAgo: 3 }]);
    currentUserId = leaving.id;

    for (const toUserId of [stranger.id, leaving.id, 'no-such-user']) {
      const refused = await call(
        'DELETE',
        '/users/me',
        deleteBody(leaving, { [org]: { action: 'transfer', toUserId } }),
      );
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('ORGANIZATION_TRANSFER_TARGET_INVALID');
    }
    expect(await personExists(leaving)).toBe(true);
    expect(await activeOwners(org)).toEqual([leaving.id]);
    expect(await deletedEventsFor(leaving.id)).toHaveLength(0);

    // A removed member is not an active member either.
    await getDb()
      .update(accountMembers)
      .set({ status: 'removed' })
      .where(and(eq(accountMembers.accountId, org), eq(accountMembers.memberUserId, member.id)));
    const removed = await call(
      'DELETE',
      '/users/me',
      deleteBody(leaving, { [org]: { action: 'transfer', toUserId: member.id } }),
    );
    expect(removed.status).toBe(400);
    expect(await personExists(leaving)).toBe(true);

    // Retry without a decision: nobody else is left, so the organization closes with them.
    expect((await call('DELETE', '/users/me', deleteBody(leaving))).status).toBe(200);
    expect(await personExists(leaving)).toBe(false);
    await expectNeverOwnerless(org);
  });

  it('rejects a decision about an account the person does not solely own', async () => {
    const leaving = await seedPerson('leaving');
    const second = await seedPerson('second');
    const other = await seedPerson('other');
    const shared = await seedOrg(leaving, [{ person: second, role: 'admin', joinedDaysAgo: 5 }]);
    await getDb()
      .update(accountMembers)
      .set({ role: 'owner' })
      .where(and(eq(accountMembers.accountId, shared), eq(accountMembers.memberUserId, second.id)));
    const foreign = await seedOrg(other);
    currentUserId = leaving.id;

    for (const accountId of [shared, foreign, 'unknown-account']) {
      const refused = await call(
        'DELETE',
        '/users/me',
        deleteBody(leaving, { [accountId]: { action: 'delete' } }),
      );
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('ORGANIZATION_NOT_SOLELY_OWNED');
    }
    expect(await personExists(leaving)).toBe(true);
    expect(await accountStatus(foreign)).toBe('active');
    expect(await accountStatus(shared)).toBe('active');
  });

  it('rejects a malformed organizations object', async () => {
    const leaving = await seedPerson('leaving');
    currentUserId = leaving.id;
    for (const organizations of [
      { x: { action: 'transfer' } },
      { x: { action: 'delete', toUserId: 'y' } },
      { x: { action: 'explode' } },
      [],
    ]) {
      const refused = await call('DELETE', '/users/me', deleteBody(leaving, organizations));
      expect(refused.status).toBe(400);
    }
    expect(await personExists(leaving)).toBe(true);
  });

  it('leaves an organization with another active owner untouched', async () => {
    const leaving = await seedPerson('leaving');
    const second = await seedPerson('second');
    const org = await seedOrg(leaving, [{ person: second, role: 'admin', joinedDaysAgo: 5 }]);
    await getDb()
      .update(accountMembers)
      .set({ role: 'owner' })
      .where(and(eq(accountMembers.accountId, org), eq(accountMembers.memberUserId, second.id)));
    currentUserId = leaving.id;

    const response = await call('DELETE', '/users/me', deleteBody(leaving));
    expect(response.status).toBe(200);
    expect(response.body.data?.organizations).toEqual([]);
    expect(await activeOwners(org)).toEqual([second.id]);
    expect(await accountStatus(org)).toBe('active');
    expect(await deletedEventsFor(org)).toHaveLength(0);
  });

  it('settles every organization the person solely owns in one deletion', async () => {
    const leaving = await seedPerson('leaving');
    const member = await seedPerson('member');
    const withMember = await seedOrg(leaving, [
      { person: member, role: 'editor', joinedDaysAgo: 1 },
    ]);
    const alone = await seedOrg(leaving);
    const explicitDelete = await seedOrg(leaving, [
      { person: member, role: 'admin', joinedDaysAgo: 1 },
    ]);
    currentUserId = leaving.id;

    const response = await call(
      'DELETE',
      '/users/me',
      deleteBody(leaving, { [explicitDelete]: { action: 'delete' } }),
    );
    expect(response.status).toBe(200);
    const outcomes = response.body.data?.organizations ?? [];
    expect(outcomes).toHaveLength(3);
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { accountId: withMember, outcome: 'transferred', toUserId: member.id },
        { accountId: alone, outcome: 'closed' },
        { accountId: explicitDelete, outcome: 'closed' },
      ]),
    );
    for (const org of [withMember, alone, explicitDelete]) await expectNeverOwnerless(org);
    // One `account.deleted` per closed account, one for the person, none for the transferred one.
    expect(await deletedEventsFor(withMember)).toHaveLength(0);
    expect(await deletedEventsFor(alone)).toHaveLength(1);
    expect(await deletedEventsFor(explicitDelete)).toHaveLength(1);
    expect(await deletedEventsFor(leaving.id)).toHaveLength(1);
  });

  it('is never blocked by an organization with financial holds: it is archived, not refused', async () => {
    const leaving = await seedPerson('leaving');
    const org = await seedOrg(leaving);
    // A live BYOK connection and a funded wallet: the holds an organization's own delete refuses on.
    const provider = `prv${tag().replace(/-/g, '')}`;
    await getDb().insert(inferenceProviders).values({
      slug: provider,
      displayName: 'Org Hold Provider',
      kind: 'customer_byok',
      retainsPayloads: false,
      retentionDays: 0,
      trainsOnCustomerData: false,
      zeroDataRetentionAvailable: true,
    });
    const connectionId = uuidv7();
    await getDb()
      .insert(inferenceProviderConnections)
      .values({
        id: connectionId,
        provider,
        ownerAccountId: org,
        scopeKind: 'account',
        applicationId: null,
        environment: 'production',
        status: 'active',
        custodyState: 'ready',
        credentialHandle: `kcred_${'a'.repeat(16)}${randomUUID()
          .replace(/-/g, '')
          .slice(0, 10)
          .replace(/[0189]/g, 'a')}`,
        credentialRevision: 1,
        validationState: 'valid',
      });
    const [wallet] = await getDb()
      .insert(wallets)
      .values({ userId: org, balance: '2.5' })
      .returning({ id: wallets.id });
    currentUserId = leaving.id;

    // Control: the organization's own delete DOES refuse on these holds, so the
    // success below is the person's deletion not waiting for them.
    await expect(accountService.archiveAccount(org)).rejects.toThrow(/provider credentials/);
    expect(await accountStatus(org)).toBe('active');

    const response = await call('DELETE', '/users/me', deleteBody(leaving));
    expect(response.status).toBe(200);
    expect(response.body.data?.organizations).toEqual([{ accountId: org, outcome: 'closed' }]);
    expect(await personExists(leaving)).toBe(false);
    expect(await accountStatus(org)).toBe('archived');
    // The retained records are kept.
    expect(
      await getDb().select({ id: wallets.id }).from(wallets).where(eq(wallets.id, wallet.id)),
    ).toHaveLength(1);
    expect(
      await getDb()
        .select({ id: inferenceProviderConnections.id })
        .from(inferenceProviderConnections)
        .where(eq(inferenceProviderConnections.id, connectionId)),
    ).toHaveLength(1);
    await expectNeverOwnerless(org);
  });

  it('settles organizations when the person themselves is retained (archived), not deleted', async () => {
    const leaving = await seedPerson('leaving');
    const member = await seedPerson('member');
    const org = await seedOrg(leaving, [{ person: member, role: 'editor', joinedDaysAgo: 2 }]);
    await getDb().insert(wallets).values({ userId: leaving.id, balance: '1.5' });
    currentUserId = leaving.id;

    const response = await call('DELETE', '/users/me', deleteBody(leaving));
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ retained: true });
    expect(response.body.data?.organizations).toEqual([
      { accountId: org, outcome: 'transferred', toUserId: member.id },
    ]);
    expect(await accountStatus(leaving.id)).toBe('archived');
    // The archived person keeps their row, so their membership must not linger as an "owner".
    expect(await activeOwners(org)).toEqual([member.id]);
    await expectNeverOwnerless(org);
  });

  it('treats an account whose parent still has another owner as not ownerless', async () => {
    const leaving = await seedPerson('leaving');
    const parentOwner = await seedPerson('parent-owner');
    const parent = await seedOrg(parentOwner);
    const [child] = await getDb()
      .insert(users)
      .values({
        username: `child-${tag()}`,
        kind: 'project',
        parentAccountId: parent,
        rootAccountId: parent,
      })
      .returning({ id: users.id });
    // The materialised path the account graph reads.
    await getDb().execute(
      sql`insert into user_ancestors (user_id, depth, ancestor_id) values (${child.id}, 0, ${parent})`,
    );
    await getDb().insert(accountMembers).values({
      accountId: child.id,
      memberUserId: leaving.id,
      role: 'owner',
      status: 'active',
      inherit: true,
    });

    currentUserId = leaving.id;
    const check = await call('GET', '/users/me/deletion-check');
    expect(check.body.data?.ownedOrganizations).toEqual([]);
  });
});

describe('an organization the database will not give a new owner', () => {
  it('is closed instead, and the deletion still succeeds', async () => {
    const leaving = await seedPerson('leaving');
    const member = await seedPerson('member');
    const org = await seedOrg(leaving, [{ person: member, role: 'admin', joinedDaysAgo: 3 }]);
    // A directory organization that is no longer operating refuses a new owner (23514).
    // Detached from its founder first: the database also refuses to re-parent such an
    // organization, which the founder's deletion would otherwise do (`SET NULL`).
    await getDb()
      .update(users)
      .set({ parentAccountId: null, rootAccountId: null })
      .where(eq(users.id, org));
    await getDb()
      .update(organizationProfiles)
      .set({ status: 'inactive' })
      .where(eq(organizationProfiles.accountId, org));
    currentUserId = leaving.id;

    const response = await call('DELETE', '/users/me', deleteBody(leaving));

    expect(response.status).toBe(200);
    expect(response.body.data?.organizations).toEqual([{ accountId: org, outcome: 'closed' }]);
    expect(await personExists(leaving)).toBe(false);
    expect(await accountStatus(org)).toBe('archived');
    await expectNeverOwnerless(org);
  });
});
