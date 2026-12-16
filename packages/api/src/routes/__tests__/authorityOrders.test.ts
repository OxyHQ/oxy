/**
 * Orders from public authorities (DSA art. 9 and 10; docs/moderation/legal-flows-design.md §2), over
 * real `node:http`, the REAL AssetService and a REAL Postgres. Stubbed: the session, the rate
 * limiters, S3 (an in-memory map that also keeps user metadata) and the authority registry (passed in).
 *
 *  1. Only a signed-in account whose verified mailbox is on a registered authority may send one.
 *  2. An art. 9 order on an Oxy file is applied at once: restricted in the territory, the owner told
 *     with a statement that names the authority and offers no jury appeal, the authority sent an
 *     acknowledgement and a confirmation, every step in the append-only log.
 *  3. An order that forbids telling the person stores the statement and tells nobody until released.
 *  4. A Mention post is restricted by a directive; the application's answer completes the order.
 *  5. An art. 10 order is answered with a closed set of data, the person told unless forbidden.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { and, asc, eq } from '@oxy.so/db/drizzle';

let mockUser: { _id: string; isStaff: boolean } = { _id: 'nobody', isStaff: false };
const mockObjects = new Map<string, Buffer>();
const mockMetadata = new Map<string, Record<string, string>>();
const mockS3 = {
  setObjectMetadata: jest.fn(async (key: string, changes: Record<string, string | null>) => {
    const next = { ...(mockMetadata.get(key) ?? {}) };
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) delete next[name];
      else next[name] = value;
    }
    mockMetadata.set(key, next);
    return true;
  }),
  uploadStream: jest.fn(async (key: string, body: Readable) => {
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    mockObjects.set(key, Buffer.concat(chunks));
    return {};
  }),
  uploadBuffer: jest.fn(async (key: string, body: Buffer) => {
    mockObjects.set(key, body);
    return {};
  }),
  fileExists: jest.fn(async (key: string) => mockObjects.has(key)),
  copyFile: jest.fn(async (from: string, to: string) => {
    const bytes = mockObjects.get(from);
    if (!bytes) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    mockObjects.set(to, bytes);
  }),
  deleteFile: jest.fn(async (key: string) => {
    mockObjects.delete(key);
  }),
  listFiles: jest.fn(async () => []),
  getPresignedUploadUrl: jest.fn(async (key: string) => `https://signed.example/${key}`),
  getPresignedDownloadUrl: jest.fn(async (key: string) => `https://signed.example/${key}`),
  getObjectStreamRange: jest.fn(async (key: string) => {
    const bytes = mockObjects.get(key);
    if (!bytes) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    return { body: Readable.from([bytes]), contentLength: bytes.length, statusCode: 200 };
  }),
};

const mockSources = new Map<string, Buffer>();
jest.mock('@oxy.so/core/server', () => {
  const actual = jest.requireActual('@oxy.so/core/server');
  return {
    ...actual,
    safeFetch: async (url: string, options: Record<string, unknown> = {}) => {
      const body = mockSources.get(url);
      if (!body) return actual.safeFetch(url, options);
      const response = new PassThrough() as PassThrough & {
        statusCode: number;
        headers: Record<string, string>;
      };
      response.statusCode = 200;
      response.headers = { 'content-type': 'image/png', 'content-length': String(body.length) };
      response.end(body);
      return { response, status: 200, headers: response.headers, finalUrl: url };
    },
  };
});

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
jest.mock('../../middleware/optionalAuth', () => ({
  optionalAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
  getMediaViewerUserId: () => undefined,
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../services/s3ServiceSingleton', () => ({ s3Service: mockS3 }));
jest.mock('../../services/variantService', () => ({
  VariantService: class {
    generateVariants = jest.fn(() => Promise.resolve());
  },
}));
jest.mock('../../queue/assetVariants.queue', () => ({
  enqueueAssetVariantGeneration: jest.fn(() => Promise.resolve()),
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications, blockedContentHashes, files, users } from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import { MENTION_APPLICATION_ID } from '../../config/firstPartyContentUrls';
import type { AuthorityEntry } from '../../config/authorityRegistry';
import {
  authorityOrderEvents,
  authorityOrders,
  authorityOrderTargets,
  fileGeoRestrictions,
  moderationDirectives,
  moderationMailOutbox,
  notifications,
  statementsOfReasons,
} from '../../db/schema';
import {
  getOrderView,
  readOrderInformation,
  releaseOrderNotice,
  submitAuthorityOrder,
} from '../../services/legalModeration/authorityOrders.service';
import { handleDirectiveAcknowledged } from '../../services/legalModeration/directiveAcknowledgements';
import { acknowledgeDirective } from '../../services/legalModeration/moderationDirectives.service';
import { openSecret } from '../../utils/secretBox';
import authorityOrdersRouter from '../authorityOrders';

import { assetService } from '../../services/assetServiceSingleton';
import { renderContentClaimMail } from '../../services/contentClaims/contentClaim.mail';
import { sealFileWebhookSecret } from '../../services/fileEvents.service';
import fileCache from '../../utils/fileCache';

jest.setTimeout(120_000);

let server: http.Server;

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  // biome-ignore lint/suspicious/noExplicitAny: a JSON response read loosely in assertions
  body: any;
  raw: Buffer;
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
          const raw = Buffer.concat(chunks);
          let parsed: unknown = raw.toString('utf8');
          try {
            parsed = raw.length ? JSON.parse(raw.toString('utf8')) : {};
          } catch {
            // bytes, or a redirect
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed, raw });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function account(options: { staffCapabilities?: string[]; isStaff?: boolean } = {}) {
  const [row] = await getDb()
    .insert(users)
    .values({
      color: 'teal',
      username: `u${randomBytes(5).toString('hex')}`,
      email: `${randomBytes(5).toString('hex')}@example.com`,
      isStaff: options.isStaff ?? false,
      staffCapabilities: (options.staffCapabilities ?? []) as never,
    })
    .returning({ id: users.id });
  return row.id;
}

async function reviewer(): Promise<string> {
  const id = await account({ isStaff: true, staffCapabilities: ['content:claims'] });
  mockUser = { _id: id, isStaff: true };
  return id;
}

async function application(subscribed: boolean, fixedId?: string): Promise<string> {
  const id = fixedId ?? randomBytes(12).toString('hex');
  await getDb()
    .insert(applications)
    .values({
      id,
      name: `app-${id.slice(0, 6)}`,
      ownerAccountId: await account(),
      type: 'first_party',
      ...(subscribed
        ? {
            filesWebhookUrl: 'https://receiver.example/files',
            filesWebhookSecretCiphertext: sealFileWebhookSecret(id, 'whsec_x'),
            filesWebhookVerifiedAt: new Date(),
          }
        : {}),
    })
    .onConflictDoNothing();
  return id;
}

const png = () =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(48)]);

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** A stored row of `bytes` with its object in the store. */
async function storedRow(
  bytes: Buffer,
  owner: { ownerUserId?: string; ownerApplicationId?: string },
  options: {
    visibility?: 'public' | 'private';
    status?: 'active' | 'trash';
    createdAt?: Date;
  } = {},
) {
  const sha = sha256(bytes);
  const visibility = options.visibility ?? 'private';
  const base = `content/2026/10/${sha.slice(0, 2)}/${sha}.png`;
  const storageKey = visibility === 'public' ? `public/${base}` : base;
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256: sha,
      size: bytes.length,
      mime: 'image/png',
      ext: 'png',
      ownerUserId: owner.ownerUserId ?? null,
      ownerApplicationId: owner.ownerApplicationId ?? null,
      visibility,
      status: options.status ?? 'active',
      trashedAt: options.status === 'trash' ? new Date() : null,
      storageKey,
      originalName: 'photo.png',
      metadata: {},
      ...(options.createdAt ? { createdAt: options.createdAt } : {}),
    })
    .returning();
  mockObjects.set(storageKey, bytes);
  return row;
}

const registry: AuthorityEntry[] = [
  {
    id: 'es-court',
    name: 'Juzgado de Instrucción 7 de Madrid',
    memberState: 'ES',
    kind: 'court',
    emailDomains: ['justicia.example'],
    orderKinds: ['illegal_content', 'information'],
  },
  {
    id: 'fr-dsc',
    name: 'Autorité de régulation',
    memberState: 'FR',
    kind: 'dsc',
    emailDomains: ['arcom.example'],
    orderKinds: ['illegal_content'],
  },
];

async function officer(domain = 'justicia.example') {
  const email = `officer-${randomBytes(3).toString('hex')}@${domain}`;
  const [row] = await getDb()
    .insert(users)
    .values({ color: 'teal', username: `o${randomBytes(5).toString('hex')}`, email })
    .returning({ id: users.id });
  return { userId: row.id, email };
}

const options = { apiHosts: ['api.oxy.so'], registry };

function order(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'illegal_content' as const,
    orderReference: `ES-${randomBytes(4).toString('hex')}`,
    legalBasis: 'Article 510 of the Spanish Criminal Code',
    reasons: 'The material incites hatred against a group and is illegal under Spanish law.',
    issuedAt: '2026-12-14T09:00:00Z',
    targets: [] as string[],
    action: 'geo_restrict' as const,
    userNotice: { mode: 'allowed' as const },
    ...overrides,
  };
}

async function mails(orderId: string) {
  return getDb()
    .select()
    .from(moderationMailOutbox)
    .where(
      and(
        eq(moderationMailOutbox.subjectType, 'authority_order'),
        eq(moderationMailOutbox.subjectRefId, orderId),
      ),
    )
    .orderBy(asc(moderationMailOutbox.createdAt), asc(moderationMailOutbox.id));
}

async function eventTypes(orderId: string) {
  return (
    await getDb()
      .select({ type: authorityOrderEvents.type })
      .from(authorityOrderEvents)
      .where(eq(authorityOrderEvents.orderId, orderId))
      .orderBy(asc(authorityOrderEvents.createdAt), asc(authorityOrderEvents.id))
  ).map((row) => row.type);
}

beforeAll(async () => {
  process.env.DEVICE_ID_SALT ??= 'test-device-id-salt-that-is-long-enough-000';
  process.env.ASSET_CDN_URL = 'https://cloud.oxy.so';
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/authority-orders', authorityOrdersRouter);
  app.use(errorHandler);
  server = app.listen(0);
});

afterAll(async () => {
  await assetService.settleStoragePurges();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

beforeEach(() => {
  fileCache.clear();
  mockServiceApp.current = null;
});

describe('who may send an order', () => {
  it('refuses an account that is not on a registered authority, over HTTP, and anyone who is not signed in', async () => {
    const stranger = await officer('gmail.example');
    mockUser = { _id: stranger.userId, isStaff: false };
    const refused = await send(
      'POST',
      '/authority-orders',
      order({ targets: ['https://mention.org/p/x'] }),
    );
    expect(refused.status).toBe(403);
    expect(refused.body.code ?? refused.body.error).toBe('AUTHORITY_NOT_REGISTERED');
    expect(await getDb().select().from(authorityOrders)).not.toContainEqual(
      expect.objectContaining({ submittedByUserId: stranger.userId }),
    );
  });

  it('refuses a mailbox whose domain only looks like an authority’s, and a kind the authority may not send', async () => {
    const lookalike = await officer('notjusticia.example');
    await expect(
      submitAuthorityOrder(
        order({ targets: ['https://mention.org/p/x'] }) as never,
        lookalike,
        options,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'AUTHORITY_NOT_REGISTERED' });
    const french = await officer('arcom.example');
    await expect(
      submitAuthorityOrder(
        order({
          kind: 'information',
          targets: [],
          subject: { handle: 'someone' },
          informationRequested: 'Registration data',
        }) as never,
        french,
        options,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'AUTHORITY_ORDER_KIND_NOT_ALLOWED' });
  });

  it('refuses an order that is malformed, over HTTP', async () => {
    const op = await officer();
    mockUser = { _id: op.userId, isStaff: false };
    expect((await send('POST', '/authority-orders', { kind: 'illegal_content' })).status).toBe(400);
    expect((await send('POST', '/authority-orders', order({ targets: [] }))).status).toBe(400);
    expect(
      (
        await send(
          'POST',
          '/authority-orders',
          order({ targets: ['https://x.example/p'], action: 'remove' }),
        )
      ).status,
    ).toBe(400);
  });
});

describe('an art. 9 order on an Oxy file', () => {
  it('restricts it in the territory at once, tells the owner without a jury appeal, and confirms the effect', async () => {
    const owner = await account();
    const file = await storedRow(png(), { ownerUserId: owner }, { visibility: 'public' });
    const op = await officer();
    const view = await submitAuthorityOrder(
      order({
        targets: [`https://cloud.oxy.so/${file.id}`],
        deadlineAt: '2099-01-01T00:00:00Z',
      }) as never,
      op,
      options,
    );
    expect(view).toMatchObject({
      state: 'confirmed',
      action: 'geo_restrict',
      territorialScope: ['ES'],
      withinDeadline: true,
    });
    expect(view.targets[0]).toMatchObject({ resolution: 'file', enforcedAt: expect.any(String) });

    // The file is restricted in Spain: its public objects say so, for the Worker to read.
    const [restriction] = await getDb()
      .select()
      .from(fileGeoRestrictions)
      .where(eq(fileGeoRestrictions.fileId, file.id));
    expect(restriction).toMatchObject({
      countries: ['ES'],
      sourceType: 'authority_order',
      sourceId: view.id,
    });
    const stored = mockMetadata.get(file.storageKey);
    expect(stored).toEqual({ 'geo-block': 'ES' });
    // …and it is still served elsewhere: the file itself is untouched.
    expect((await getDb().select().from(files).where(eq(files.id, file.id)))[0].status).toBe(
      'active',
    );

    // The owner's statement: an authority decided, nobody to appeal to at Oxy.
    const [statement] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.sourceId, view.id));
    expect(statement).toMatchObject({
      subjectUserId: owner,
      trigger: 'authority_order',
      decisionBasis: 'authority',
      decisionAutomated: false,
      restrictionType: 'content_geo_restricted',
      territorialScope: ['ES'],
      groundCode: 'authority.dsa_art9',
      notice: 'deliver',
    });
    expect(statement.contest).toMatchObject({ kind: 'authority_redress', url: null });
    expect(statement.redress.map((entry) => entry.kind)).toEqual(['authority', 'court']);
    expect(statement.redress[0]).toMatchObject({
      authority: 'Juzgado de Instrucción 7 de Madrid',
      memberState: 'ES',
    });
    expect(statement.redress[0].text).toContain('Juzgado de Instrucción 7 de Madrid');
    expect(statement.redress[0].text).toContain('ES');
    const [told] = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, statement.id));
    expect(told.recipientId).toBe(owner);

    // The authority is acknowledged and then told what happened, at its own verified mailbox.
    const sent = await mails(view.id);
    expect(sent.map((mail) => mail.purpose)).toEqual([
      'authority_order_acknowledgement',
      'authority_order_effect',
    ]);
    for (const mail of sent) {
      expect(mail.toUserId).toBeNull();
      expect(openSecret(mail.toAddressCiphertext as string, `moderation-mail|${mail.id}`)).toBe(
        op.email,
      );
    }
    expect(sent[1].bodyText).toContain(`restricted in ES`);
    expect(await eventTypes(view.id)).toEqual([
      'received',
      'acknowledged',
      'user_notified',
      'applied',
      'effect_confirmed',
    ]);
  });

  it('is the same order when sent again, and only its own authority can read it', async () => {
    const owner = await account();
    const file = await storedRow(png(), { ownerUserId: owner }, { visibility: 'public' });
    const op = await officer();
    const input = order({ targets: [`https://cloud.oxy.so/${file.id}`] });
    const first = await submitAuthorityOrder(input as never, op, options);
    const again = await submitAuthorityOrder(input as never, op, options);
    expect(again.id).toBe(first.id);
    expect((await mails(first.id)).length).toBe(2);
    expect(
      await getDb()
        .select()
        .from(statementsOfReasons)
        .where(eq(statementsOfReasons.sourceId, first.id)),
    ).toHaveLength(1);

    // Another officer of the same authority reads it; another authority's is told there is none.
    const colleague = await officer();
    expect((await getOrderView(first.id, colleague, { registry })).id).toBe(first.id);
    const other = await officer('arcom.example');
    await expect(getOrderView(first.id, other, { registry })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('removes everywhere only when the order says why, and then the Worker is told every country', async () => {
    const owner = await account();
    const file = await storedRow(png(), { ownerUserId: owner }, { visibility: 'public' });
    const op = await officer();
    const view = await submitAuthorityOrder(
      order({
        targets: [`https://cloud.oxy.so/${file.id}`],
        action: 'remove',
        worldwideJustification: 'The material is illegal in every member state.',
      }) as never,
      op,
      options,
    );
    expect(view).toMatchObject({ action: 'remove', territorialScope: ['*'] });
    expect(mockMetadata.get(file.storageKey)).toEqual({ 'geo-block': '*' });
    const [statement] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.sourceId, view.id));
    expect(statement.restrictionType).toBe('content_removed');
    expect(statement.territorialScope).toBeNull();
  });

  it('rejects an order whose links match nothing and says why to the authority', async () => {
    const op = await officer();
    const view = await submitAuthorityOrder(
      order({ targets: ['https://elsewhere.example/post/1'] }) as never,
      op,
      options,
    );
    expect(view.state).toBe('rejected');
    const sent = await mails(view.id);
    expect(sent.map((mail) => mail.purpose)).toEqual(['authority_order_rejected']);
    expect(sent[0].bodyText).toContain('could not apply it');
  });
});

describe('an order that forbids telling the person', () => {
  it('stores the statement, tells nobody, and delivers once the authority lifts the prohibition', async () => {
    const owner = await account();
    const file = await storedRow(png(), { ownerUserId: owner }, { visibility: 'public' });
    const op = await officer();
    const view = await submitAuthorityOrder(
      order({
        targets: [`https://cloud.oxy.so/${file.id}`],
        userNotice: { mode: 'prohibited' },
      }) as never,
      op,
      options,
    );
    const [statement] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.sourceId, view.id));
    expect(statement.notice).toBe('withheld');
    expect(
      await getDb().select().from(notifications).where(eq(notifications.recipientId, owner)),
    ).toHaveLength(0);
    expect(await eventTypes(view.id)).toContain('user_notice_withheld');
    expect((await mails(view.id))[1].bodyText).toContain('was not told');

    expect(await releaseOrderNotice(view.id, op, { registry })).toEqual({ released: 1 });
    expect(
      await getDb().select().from(notifications).where(eq(notifications.recipientId, owner)),
    ).toHaveLength(1);
    expect(await releaseOrderNotice(view.id, op, { registry })).toEqual({ released: 0 });
    expect(await eventTypes(view.id)).toContain('user_notice_released');
  });
});

describe('a Mention post', () => {
  it('is restricted by a directive for the territory, and the application’s answer completes the order', async () => {
    const mention = await application(false, MENTION_APPLICATION_ID);
    const author = await account();
    const media = await storedRow(png(), { ownerUserId: author }, { visibility: 'public' });
    const op = await officer();
    const view = await submitAuthorityOrder(
      order({ targets: ['https://mention.org/p/post-77'] }) as never,
      op,
      options,
    );
    expect(view.state).toBe('applying');
    const [directive] = await getDb()
      .select()
      .from(moderationDirectives)
      .where(eq(moderationDirectives.sourceId, view.id));
    expect(directive).toMatchObject({
      action: 'geo_restrict',
      scopeCountries: ['ES'],
      entityType: 'post',
      entityId: 'post-77',
      sourceType: 'authority_order',
      sourceId: view.id,
    });
    expect((await mails(view.id)).map((mail) => mail.purpose)).toEqual([
      'authority_order_acknowledgement',
    ]);

    await acknowledgeDirective(
      mention,
      directive.id,
      { outcome: 'applied', author: { userId: author }, files: [{ fileId: media.id }] },
      handleDirectiveAcknowledged,
    );
    expect((await getOrderView(view.id, op, { registry })).state).toBe('confirmed');
    expect((await mails(view.id)).map((mail) => mail.purpose)).toEqual([
      'authority_order_acknowledgement',
      'authority_order_effect',
    ]);
    const [statement] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.sourceId, view.id));
    expect(statement).toMatchObject({ subjectUserId: author, decisionBasis: 'authority' });
    expect(statement.contentRef).toMatchObject({
      applicationId: mention,
      entityType: 'post',
      entityId: 'post-77',
      fileIds: [media.id],
    });
    // The media the post showed is restricted at the edge too.
    expect(mockMetadata.get(media.storageKey)).toEqual({ 'geo-block': 'ES' });
    const [target] = await getDb()
      .select()
      .from(authorityOrderTargets)
      .where(eq(authorityOrderTargets.orderId, view.id));
    expect(target).toMatchObject({ authorUserId: author, statementId: statement.id });
  });

  it('closes a target the application does not hold, and says so to the authority', async () => {
    const mention = await application(false, MENTION_APPLICATION_ID);
    const op = await officer();
    const view = await submitAuthorityOrder(
      order({ targets: ['https://mention.org/p/gone-1'] }) as never,
      op,
      options,
    );
    const [directive] = await getDb()
      .select()
      .from(moderationDirectives)
      .where(
        and(
          eq(moderationDirectives.applicationId, mention),
          eq(moderationDirectives.sourceId, view.id),
        ),
      );
    await acknowledgeDirective(
      mention,
      directive.id,
      { outcome: 'not_found', files: [] },
      handleDirectiveAcknowledged,
    );
    const done = await getOrderView(view.id, op, { registry });
    expect(done.state).toBe('confirmed');
    expect(done.targets[0].note).toContain('holds no such content');
    expect((await mails(view.id))[1].bodyText).toContain('not applied');
  });
});

describe('an art. 10 order', () => {
  it('answers with a closed set of account data, tells the person, and logs every read', async () => {
    const person = await account();
    const [row] = await getDb()
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, person));
    const op = await officer();
    const view = await submitAuthorityOrder(
      order({
        kind: 'information',
        targets: [],
        subject: { handle: `@${row.username}` },
        informationRequested: 'Registration data of the account that posted the material.',
      }) as never,
      op,
      options,
    );
    expect(view.state).toBe('confirmed');
    const info = await readOrderInformation(view.id, op, { registry });
    expect(Object.keys(info).sort()).toEqual([
      'accountCreatedAt',
      'accountId',
      'accountStatus',
      'email',
      'username',
    ]);
    expect(info).toMatchObject({ accountId: person, username: row.username });
    await expect(
      readOrderInformation(view.id, await officer('arcom.example'), { registry }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(await eventTypes(view.id)).toContain('information_provided');
    expect(
      await getDb().select().from(notifications).where(eq(notifications.recipientId, person)),
    ).toHaveLength(1);
    expect(
      (
        await getDb()
          .select()
          .from(moderationMailOutbox)
          .where(
            and(
              eq(moderationMailOutbox.toUserId, person),
              eq(moderationMailOutbox.purpose, 'authority_order_user_notice'),
            ),
          )
      ).length,
    ).toBe(1);
  });

  it('does not tell the person when the order forbids it, and rejects a recipient that does not exist', async () => {
    const person = await account();
    const [row] = await getDb()
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, person));
    const op = await officer();
    await submitAuthorityOrder(
      order({
        kind: 'information',
        targets: [],
        subject: { handle: row.username },
        informationRequested: 'Registration data.',
        userNotice: { mode: 'prohibited' },
      }) as never,
      op,
      options,
    );
    expect(
      await getDb().select().from(notifications).where(eq(notifications.recipientId, person)),
    ).toHaveLength(0);
    const nobody = await submitAuthorityOrder(
      order({
        kind: 'information',
        targets: [],
        subject: { handle: 'no-such-handle-9' },
        informationRequested: 'Registration data.',
      }) as never,
      op,
      options,
    );
    expect(nobody.state).toBe('rejected');
  });
});

describe('the log', () => {
  it('cannot be edited', async () => {
    const owner = await account();
    const file = await storedRow(png(), { ownerUserId: owner }, { visibility: 'public' });
    await submitAuthorityOrder(
      order({ targets: [`https://cloud.oxy.so/${file.id}`] }) as never,
      await officer(),
      options,
    );
    await expect(getDb().update(authorityOrderEvents).set({ type: 'failed' })).rejects.toThrow();
    await expect(getDb().delete(authorityOrderEvents)).rejects.toThrow();
  });
});
