/**
 * Mention's Bluesky identities (Mention docs/bluesky-native.md) against a REAL
 * Postgres, through the real service-token middleware.
 *
 * What is pinned:
 *  - only the attested workload of Mention's backend task may create a rotation
 *    key or register a DID;
 *  - the key is created once, sealed, and answered as a `did:key`; the routes are
 *    closed (503) without the key-encryption key;
 *  - a DID is recorded only when its PLC document names Oxy's key first, Mention's
 *    PDS and the handle, and only for one account;
 *  - a recorded DID resolves to its local account, and identity resolution never
 *    treats it as a remote one.
 */

import crypto, { randomUUID } from 'node:crypto';
import { eq, inArray } from '@oxy.so/db/drizzle';
import express from 'express';
import request from 'supertest';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applicationWorkloadIdentities, applications, users } from '../../db/schema';
import { atprotoIdentities } from '../../db/schema/atprotoIdentities';
import { userLinkedAccounts } from '../../db/schema/userLinkedAccounts';
import { errorHandler } from '../../middleware/errorHandler';
import {
  MENTION_APPLICATION_ID,
  MENTION_TASK_WORKLOAD_IDENTITY,
} from '../../scripts/seedOxyApplicationsSpecs';
import { isOwnAtprotoDid } from '../../services/federation/atprotoIdentity.service';
import { mintServiceToken } from '../../services/serviceTokenMint.service';
import { bindWorkloadIdentity } from '../../services/workloadIdentityBinding.service';
import { openRotationKey } from '../../utils/atprotoKeyBox';
import federationRouter from '../federation';

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

/** The PLC document the next registration reads. */
let plcDocument: Record<string, unknown> | null = null;
jest.mock('../../services/federation/transport', () => {
  const actual = jest.requireActual('../../services/federation/transport');
  return {
    ...actual,
    safeFederationFetch: jest.fn(async () =>
      plcDocument ? { status: 200, response: { destroy: jest.fn() } } : null,
    ),
    readFederationJson: jest.fn(async () => plcDocument),
  };
});

const app = express().use(express.json()).use('/federation', federationRouter).use(errorHandler);
const suffix = () => randomUUID().replace(/-/g, '').slice(0, 12);
const accounts: string[] = [];
const bindings: string[] = [];

async function account(type: 'local' | 'federated' = 'local'): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ username: `u${suffix()}`, type })
    .returning({ id: users.id });
  accounts.push(row.id);
  return row.id;
}

async function workload(applicationId: string, subject: string) {
  const owner = await account();
  const own = { status: 'active', isOfficial: true, type: 'first_party' } as const;
  await getDb()
    .insert(applications)
    .values({
      id: applicationId,
      name: `Own ${suffix()}`,
      ownerAccountId: owner,
      scopes: [],
      ...own,
    })
    .onConflictDoUpdate({ target: applications.id, set: own });
  const [row] = await getDb().select().from(applications).where(eq(applications.id, applicationId));
  const { binding } = await bindWorkloadIdentity({
    applicationId: row.id,
    subject,
    environment: 'development',
    actor: { isPlatformStaff: true, describedAs: 'test' },
  });
  bindings.push(binding.id);
  return mintServiceToken({
    appId: row.id,
    appName: row.name,
    credentialId: binding.attestationId,
    ownerAccountId: row.ownerAccountId,
    environment: 'development',
    tier: 'internal',
    authority: 'first_party',
  });
}

const randomDid = () =>
  `did:plc:${Array.from(crypto.randomBytes(24), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('')}`;

let mention: string;
let stranger: string;
const originalKey = process.env.ATPROTO_KEY_ENCRYPTION_KEY;

beforeAll(async () => {
  await connectPostgres();
  process.env.ATPROTO_KEY_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
  mention = await workload(MENTION_APPLICATION_ID, MENTION_TASK_WORKLOAD_IDENTITY.subject);
  stranger = await workload(randomUUID(), `arn:aws:iam::237343248947:role/test-${randomUUID()}`);
});

afterAll(async () => {
  if (originalKey === undefined) delete process.env.ATPROTO_KEY_ENCRYPTION_KEY;
  else process.env.ATPROTO_KEY_ENCRYPTION_KEY = originalKey;
  await getDb().delete(users).where(inArray(users.id, accounts));
  await getDb()
    .delete(applicationWorkloadIdentities)
    .where(inArray(applicationWorkloadIdentities.id, bindings));
  await closePostgres();
});

const rotationKey = (userId: string, token = mention) =>
  request(app)
    .post(`/federation/atproto/identities/${userId}/rotation-key`)
    .auth(token, { type: 'bearer' });

const register = (userId: string, body: { did: string; handle: string }, token = mention) =>
  request(app)
    .put(`/federation/atproto/identities/${userId}`)
    .auth(token, { type: 'bearer' })
    .send(body);

function plcFor(key: string, handle: string, endpoint = 'https://pds.mention.org') {
  return {
    rotationKeys: [key, 'did:key:zQ3shPdsRotationKey'],
    alsoKnownAs: [`at://${handle}`],
    services: { atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint } },
  };
}

describe('rotation key', () => {
  it('answers only the federation connector', async () => {
    const userId = await account();
    expect((await rotationKey(userId, stranger)).status).toBe(403);
    expect(
      (await request(app).post(`/federation/atproto/identities/${userId}/rotation-key`)).status,
    ).toBe(401);
  });

  it('creates the key once, sealed, and answers it as a did:key', async () => {
    const userId = await account();
    const first = await rotationKey(userId);
    expect(first.status).toBe(200);
    expect(first.body.data.rotationKey).toMatch(/^did:key:zQ3s/);
    const again = await rotationKey(userId);
    expect(again.body.data.rotationKey).toBe(first.body.data.rotationKey);

    const [row] = await getDb()
      .select()
      .from(atprotoIdentities)
      .where(eq(atprotoIdentities.userId, userId));
    expect(row.rotationKeySealed).not.toMatch(/^[0-9a-f]{64}$/);
    expect(openRotationKey(userId, row.rotationKeySealed)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses an account that has linked its own Bluesky account (it migrates instead)', async () => {
    const userId = await account();
    const did = randomDid();
    await getDb()
      .insert(userLinkedAccounts)
      .values({
        userId,
        network: 'atproto',
        accountKey: did,
        actorUri: did,
        handle: `own${suffix()}.bsky.social`,
        host: 'bsky.social',
        proofMethod: 'oauth',
        verifiedAt: new Date(),
      });
    const response = await rotationKey(userId);
    expect(response.status).toBe(409);
    const [row] = await getDb()
      .select()
      .from(atprotoIdentities)
      .where(eq(atprotoIdentities.userId, userId));
    expect(row).toBeUndefined();
  });

  it('refuses an account that is not local', async () => {
    expect((await rotationKey(await account('federated'))).status).toBe(404);
  });

  it('is closed without the key-encryption key', async () => {
    const key = process.env.ATPROTO_KEY_ENCRYPTION_KEY;
    delete process.env.ATPROTO_KEY_ENCRYPTION_KEY;
    try {
      expect((await rotationKey(await account())).status).toBe(503);
    } finally {
      process.env.ATPROTO_KEY_ENCRYPTION_KEY = key;
    }
  });
});

describe('registration', () => {
  it('records a DID whose PLC document matches, and resolves it to the account', async () => {
    const userId = await account();
    const key = (await rotationKey(userId)).body.data.rotationKey as string;
    const did = randomDid();
    const handle = `t${suffix()}.mention.earth`;
    plcDocument = plcFor(key, handle);

    expect((await register(userId, { did, handle })).status).toBe(200);
    expect((await register(userId, { did, handle })).status).toBe(200);
    expect(await isOwnAtprotoDid(did)).toBe(true);

    const found = await request(app)
      .get(`/federation/atproto/identities/by-did/${did}`)
      .auth(mention, { type: 'bearer' });
    expect(found.status).toBe(200);
    expect(found.body.data).toEqual({ did, userId, handle });
  });

  it('refuses a document that does not put Oxy first, or names another PDS or handle', async () => {
    const userId = await account();
    const key = (await rotationKey(userId)).body.data.rotationKey as string;
    const handle = `t${suffix()}.mention.earth`;
    for (const document of [
      { ...plcFor(key, handle), rotationKeys: ['did:key:zQ3shPdsRotationKey', key] },
      plcFor(key, handle, 'https://bsky.social'),
      plcFor(key, `other${suffix()}.mention.earth`),
    ]) {
      plcDocument = document;
      expect((await register(userId, { did: randomDid(), handle })).status).toBe(400);
    }
  });

  it('refuses a DID another account holds, a foreign handle and a keyless account', async () => {
    const owner = await account();
    const ownerKey = (await rotationKey(owner)).body.data.rotationKey as string;
    const did = randomDid();
    const handle = `t${suffix()}.mention.earth`;
    plcDocument = plcFor(ownerKey, handle);
    expect((await register(owner, { did, handle })).status).toBe(200);

    const other = await account();
    await rotationKey(other);
    expect((await register(other, { did, handle })).status).toBe(409);
    expect((await register(other, { did: randomDid(), handle: 'x.bsky.social' })).status).toBe(400);
    expect((await register(await account(), { did: randomDid(), handle })).status).toBe(404);
    expect((await register(owner, { did, handle }, stranger)).status).toBe(403);
  });

  it('refuses a DID another account has linked as its own Bluesky account', async () => {
    const did = randomDid();
    const linker = await account();
    await getDb()
      .insert(userLinkedAccounts)
      .values({
        userId: linker,
        network: 'atproto',
        accountKey: did,
        actorUri: did,
        handle: `linked${suffix()}.bsky.social`,
        host: 'bsky.social',
        proofMethod: 'oauth',
        verifiedAt: new Date(),
      });
    const userId = await account();
    const key = (await rotationKey(userId)).body.data.rotationKey as string;
    const handle = `t${suffix()}.mention.earth`;
    plcDocument = plcFor(key, handle);
    const response = await register(userId, { did, handle });
    expect(response.status).toBe(409);
  });

  it('answers 404 for a DID nobody registered', async () => {
    const response = await request(app)
      .get(`/federation/atproto/identities/by-did/${randomDid()}`)
      .auth(mention, { type: 'bearer' });
    expect(response.status).toBe(404);
  });
});
