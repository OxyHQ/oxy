/**
 * DMCA notice and takedown with nobody in the loop (17 U.S.C. § 512(c)/(g); the design is
 * docs/moderation/legal-flows-design.md §3), over real `node:http`, the REAL AssetService and a
 * REAL Postgres. Stubbed: the session and the service workload, the rate limiters and S3.
 *
 *  1. A complete notice is blocked at once with no reviewer; the owner is told with a statement
 *     of reasons and a strike is recorded; staff cannot act on it.
 *  2. An incomplete notice removes nothing and the claimant is told what is missing.
 *  3. A Mention post is restricted through a directive; the application's answer names the
 *     author and the files, which are then told and blocked.
 *  4. A counter-notice sets the statutory clock: restored on the tenth business day, once.
 *  5. The claimant's proof of suit keeps it down; the owner cannot forge it.
 *  6. A jury verdict moves the strike and never the dates.
 *  7. Confirmed strikes suspend uploads, and an appeal reaches a jury.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { and, asc, eq } from '@oxy.so/db/drizzle';

let mockUser: { _id: string; isStaff: boolean } = { _id: 'nobody', isStaff: false };
const mockObjects = new Map<string, Buffer>();
const mockS3 = {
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
import {
  applications,
  blockedContentHashes,
  contentClaimClaimants,
  contentClaimEvents,
  contentClaimNotifications,
  contentClaimTargets,
  contentClaims,
  files,
  users,
} from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import { insertFile } from '../../services/fileRepository';
import { MENTION_APPLICATION_ID } from '../../config/firstPartyContentUrls';
import {
  accountLimitations,
  contentClaimCounterNotices,
  contentClaimSuitNotices,
  copyrightStrikes,
  moderationDirectives,
  moderationJuryCases,
  moderationMailOutbox,
  statementsOfReasons,
} from '../../db/schema';
import {
  ContentClaimAutomatedError,
  startContentClaimReview,
} from '../../services/contentClaims/contentClaim.service';
import {
  proofOfSuitToken,
  reinstateCounterNotice,
} from '../../services/contentClaims/counterNoticeClock';
import { businessDaysAfter } from '../../services/dmca/businessDays';
import { applyRepeatInfringerPolicy, decideDueStrikes } from '../../services/dmca/strikes.service';
import { handleDirectiveAcknowledged } from '../../services/legalModeration/directiveAcknowledgements';
import type { DisputeGateway } from '../../services/legalModeration/crowdSourceDisputeGateway';
import { JURY_POLL_MS, runJuryCaseBatch } from '../../services/legalModeration/juryCases.service';
import { acknowledgeDirective } from '../../services/legalModeration/moderationDirectives.service';
import { appealStatement } from '../../services/legalModeration/statementAppeals';

import { assetService } from '../../services/assetServiceSingleton';
import { renderContentClaimMail } from '../../services/contentClaims/contentClaim.mail';
import { sealFileWebhookSecret } from '../../services/fileEvents.service';
import fileCache from '../../utils/fileCache';
import contentClaimsRouter from '../contentClaims';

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

/** Speak as an Oxy service's workload (or as nobody). */
function asService(appId: string | null, authority: 'first_party' | 'external' = 'first_party') {
  mockServiceApp.current = appId ? { appId, authority } : null;
}

async function claimRow(id: string) {
  const [row] = await getDb().select().from(contentClaims).where(eq(contentClaims.id, id));
  return row;
}

async function fileRow(id: string) {
  const [row] = await getDb().select().from(files).where(eq(files.id, id));
  return row;
}

async function claimByReference(reference: string) {
  const [row] = await getDb()
    .select()
    .from(contentClaims)
    .where(eq(contentClaims.reference, reference));
  return row;
}

function copyrightNotice(urls: string[], overrides: Record<string, unknown> = {}) {
  return {
    contentUrls: urls,
    description: 'My photograph “Harbor at dawn”, first published in 2024.',
    claimant: { name: 'Grace Hopper', email: 'grace@example.com', relationship: 'rights_holder' },
    statements: { goodFaith: true, accurate: true },
    signature: 'Grace Hopper',
    ...overrides,
  };
}

function notice(overrides: Record<string, unknown> = {}) {
  return {
    subscriber: {
      name: 'Owen Owner',
      address: '1 Harbor Way, Arlington, VA 22201, USA',
      phone: '+1 555 010 2030',
      email: 'owen@example.com',
    },
    material: {
      description: 'A photo of my own garden that I took.',
      location: 'https://mention.org/p/p1',
    },
    explanation: 'I took this photo myself; it is not what the claim says.',
    statements: { perjury: true, jurisdiction: true, serviceOfProcess: true, disclosure: true },
    signature: 'Owen Owner',
    ...overrides,
  };
}

async function publicFileOf(owner: string) {
  return storedRow(png(), { ownerUserId: owner }, { visibility: 'public' });
}

/** A store through the one chokepoint every upload path reaches (`insertFile`). */
async function uploadAs(owner: string) {
  const bytes = png();
  const sha = sha256(bytes);
  return insertFile({
    sha256: sha,
    size: bytes.length,
    mime: 'image/png',
    ext: 'png',
    ownerUserId: owner,
    storageKey: `content/2026/10/${sha.slice(0, 2)}/${sha}-upload.png`,
  });
}

async function sendNotice(urls: string[], overrides: Record<string, unknown> = {}) {
  const answer = await send(
    'POST',
    '/content-claims/dmca-notices',
    copyrightNotice(urls, overrides),
  );
  return { answer, claim: await claimByReference(answer.body.reference) };
}

beforeAll(async () => {
  process.env.DEVICE_ID_SALT ??= 'test-device-id-salt-that-is-long-enough-000';
  process.env.ASSET_CDN_URL = 'https://cloud.oxy.so';
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/content-claims', contentClaimsRouter);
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
  asService(null);
});

describe('a complete copyright notice', () => {
  it('blocks the file at once, tells the owner with a statement, counts a strike and leaves staff out', async () => {
    const owner = await account();
    const file = await publicFileOf(owner);
    const { answer, claim } = await sendNotice([`https://cloud.oxy.so/${file.id}`]);

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ outcome: 'actioned', missing: [] });
    expect(claim).toMatchObject({ kind: 'copyright', state: 'actioned', automated: true });
    expect((await fileRow(file.id)).status).toBe('blocked');
    expect(
      await getDb()
        .select()
        .from(blockedContentHashes)
        .where(eq(blockedContentHashes.claimId, claim.id)),
    ).toHaveLength(1);

    const events = await getDb()
      .select()
      .from(contentClaimEvents)
      .where(eq(contentClaimEvents.claimId, claim.id))
      .orderBy(asc(contentClaimEvents.createdAt), asc(contentClaimEvents.id));
    expect(events.map((event) => event.action)).toEqual(['submitted', 'auto_validated']);
    expect(events[1].actorUserId).toBeNull();

    const [statement] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(
        and(
          eq(statementsOfReasons.sourceType, 'content_claim'),
          eq(statementsOfReasons.sourceId, claim.id),
        ),
      );
    expect(statement).toMatchObject({
      subjectUserId: owner,
      decisionBasis: 'automated',
      decisionAutomated: true,
      groundCode: 'copyright.dmca_512c',
      restrictionType: 'content_removed',
    });
    expect(statement.contest).toMatchObject({ kind: 'counter_notice', handler: 'oxy' });
    expect(statement.contest.url).toContain(claim.reference);

    const [strike] = await getDb()
      .select()
      .from(copyrightStrikes)
      .where(eq(copyrightStrikes.claimId, claim.id));
    expect(strike).toMatchObject({ userId: owner, status: 'pending' });

    // The claimant is told; nobody at Oxy is asked to do anything.
    const kinds = (
      await getDb()
        .select({
          kind: contentClaimNotifications.kind,
          recipient: contentClaimNotifications.recipient,
        })
        .from(contentClaimNotifications)
        .where(eq(contentClaimNotifications.claimId, claim.id))
    )
      .map((row) => `${row.kind}:${row.recipient}`)
      .sort();
    expect(kinds).toEqual(['claim_actioned:claimant', 'claim_received:claimant']);
    await expect(startContentClaimReview(claim.id, { actorUserId: owner })).rejects.toBeInstanceOf(
      ContentClaimAutomatedError,
    );
  });

  it('works from the website form too: a strict submission is checked the same way', async () => {
    const owner = await account();
    const file = await publicFileOf(owner);
    const submitted = await send('POST', '/content-claims', {
      kind: 'copyright',
      ...copyrightNotice([`https://cloud.oxy.so/${file.id}`]),
    });
    expect(submitted.status).toBe(201);
    expect((await claimRow(submitted.body.id)).state).toBe('actioned');
    expect((await fileRow(file.id)).status).toBe('blocked');
  });
});

describe('an incomplete copyright notice', () => {
  it('removes nothing and tells the claimant what is missing', async () => {
    const owner = await account();
    const file = await publicFileOf(owner);
    const { answer, claim } = await sendNotice([`https://cloud.oxy.so/${file.id}`], {
      signature: 'Somebody Else',
      statements: { goodFaith: true },
    });
    expect(answer.body.outcome).toBe('incomplete');
    expect(answer.body.missing).toEqual(['signature', 'accuracy_statement', 'authority_statement']);
    expect(claim).toMatchObject({ state: 'rejected', automated: true });
    expect((await fileRow(file.id)).status).toBe('active');

    const [event] = await getDb()
      .select()
      .from(contentClaimEvents)
      .where(
        and(
          eq(contentClaimEvents.claimId, claim.id),
          eq(contentClaimEvents.action, 'auto_rejected_incomplete'),
        ),
      );
    expect(event.details).toMatchObject({
      missing: ['signature', 'accuracy_statement', 'authority_statement'],
    });
    const [mail] = await getDb()
      .select()
      .from(moderationMailOutbox)
      .where(eq(moderationMailOutbox.subjectRefId, claim.id));
    expect(mail).toMatchObject({ purpose: 'dmca_notice_incomplete', toUserId: null });
    expect(mail.toAddressCiphertext).not.toContain('grace@example.com');
    expect(mail.bodyText).toContain('512(c)(3)(A)(i)');
    expect(mail.bodyText).toContain(claim.reference);
  });

  it('names a location Oxy cannot find', async () => {
    const { answer } = await sendNotice(['https://elsewhere.example/post/1']);
    expect(answer.body.missing).toEqual(['material_identification']);
  });

  it('answers 400 to what is not a notice at all', async () => {
    expect((await send('POST', '/content-claims/dmca-notices', { nonsense: true })).status).toBe(
      400,
    );
  });
});

describe('a Mention post', () => {
  it('is restricted by a directive, and the application’s answer names the author and the files', async () => {
    const mention = await application(false, MENTION_APPLICATION_ID);
    const author = await account();
    const media = await publicFileOf(author);
    const { claim } = await sendNotice(['https://mention.org/p/post-1']);
    expect(claim.state).toBe('actioned');

    const [directive] = await getDb()
      .select()
      .from(moderationDirectives)
      .where(eq(moderationDirectives.sourceId, claim.id));
    expect(directive).toMatchObject({
      action: 'restrict',
      entityType: 'post',
      entityId: 'post-1',
      sourceType: 'content_claim',
      sourceId: claim.id,
      ackedAt: null,
    });
    // Nothing is known about the author yet: no statement, no strike.
    expect(
      await getDb()
        .select()
        .from(statementsOfReasons)
        .where(eq(statementsOfReasons.sourceId, claim.id)),
    ).toEqual([]);

    await acknowledgeDirective(
      mention,
      directive.id,
      { outcome: 'applied', author: { userId: author }, files: [{ fileId: media.id }] },
      handleDirectiveAcknowledged,
    );
    expect((await fileRow(media.id)).status).toBe('blocked');
    const [statement] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.sourceId, claim.id));
    expect(statement).toMatchObject({ subjectUserId: author, decisionBasis: 'automated' });
    expect(statement.contentRef).toMatchObject({
      applicationId: mention,
      entityType: 'post',
      entityId: 'post-1',
      fileIds: [media.id],
    });
    const [target] = await getDb()
      .select()
      .from(contentClaimTargets)
      .where(
        and(
          eq(contentClaimTargets.claimId, claim.id),
          eq(contentClaimTargets.resolution, 'app_resource'),
        ),
      );
    expect(target.authorUserId).toBe(author);
    expect(
      (
        await getDb().select().from(copyrightStrikes).where(eq(copyrightStrikes.claimId, claim.id))
      ).map((s) => s.userId),
    ).toEqual([author]);
    const [linked] = await getDb()
      .select()
      .from(moderationDirectives)
      .where(eq(moderationDirectives.id, directive.id));
    expect(linked.statementId).toBe(statement.id);
  });

  it('is restored by the statutory clock when the author disputes it by reference', async () => {
    const mention = await application(false, MENTION_APPLICATION_ID);
    const author = await account();
    const { claim } = await sendNotice(['https://mention.org/p/post-2']);
    const [directive] = await getDb()
      .select()
      .from(moderationDirectives)
      .where(eq(moderationDirectives.sourceId, claim.id));
    await acknowledgeDirective(
      mention,
      directive.id,
      { outcome: 'applied', author: { userId: author }, files: [] },
      handleDirectiveAcknowledged,
    );

    mockUser = { _id: author, isStaff: false };
    const sent = await send('POST', '/content-claims/counter-notices', {
      reference: claim.reference,
      ...notice(),
    });
    expect(sent.status).toBe(201);
    const [counter] = await getDb()
      .select()
      .from(contentClaimCounterNotices)
      .where(eq(contentClaimCounterNotices.claimId, claim.id));
    expect(counter.targetIds).toHaveLength(1);
    expect(
      await reinstateCounterNotice(
        counter.id,
        new Date((counter.reinstateAt as Date).getTime() - 1),
      ),
    ).toBeNull();
    expect(
      await reinstateCounterNotice(
        counter.id,
        new Date((counter.reinstateAt as Date).getTime() + 1),
      ),
    ).not.toBeNull();

    const directives = await getDb()
      .select()
      .from(moderationDirectives)
      .where(eq(moderationDirectives.sourceId, claim.id))
      .orderBy(asc(moderationDirectives.id));
    expect(directives.map((d) => d.action)).toEqual(['restrict', 'restore']);
    expect(directives[1].supersedesId).toBe(directive.id);
    expect((await claimRow(claim.id)).state).toBe('reinstated');
  });
});

describe('the statutory clock', () => {
  async function disputed() {
    const owner = await account();
    const file = await publicFileOf(owner);
    const { claim } = await sendNotice([`https://cloud.oxy.so/${file.id}`]);
    mockUser = { _id: owner, isStaff: false };
    const sent = await send('POST', '/content-claims/counter-notices', {
      reference: claim.reference,
      ...notice(),
    });
    expect(sent.status).toBe(201);
    const [counter] = await getDb()
      .select()
      .from(contentClaimCounterNotices)
      .where(eq(contentClaimCounterNotices.claimId, claim.id));
    return { owner, file, claim, counter };
  }

  it('forwards the notice at once and schedules the restoration ten business days out, with a latest date of fourteen', async () => {
    const { claim, counter, owner } = await disputed();
    expect(await claimRow(claim.id)).toMatchObject({ state: 'counter_noticed' });
    expect(counter.resolution).toBe('pending');
    const received = counter.createdAt;
    expect(counter.reinstateAt).toEqual(businessDaysAfter(received, 10));
    expect(counter.reinstateBy).toEqual(businessDaysAfter(received, 14));

    const kinds = (
      await getDb()
        .select({ kind: contentClaimNotifications.kind })
        .from(contentClaimNotifications)
        .where(eq(contentClaimNotifications.claimId, claim.id))
    ).map((row) => row.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(['claim_counter_notice_copy', 'counter_notice_received']),
    );
    expect(kinds).not.toContain('counter_notice_staff');
    const [jury] = await getDb()
      .select()
      .from(moderationJuryCases)
      .where(eq(moderationJuryCases.counterNoticeId, counter.id));
    expect(jury).toMatchObject({
      kind: 'copyright_counter_notice',
      status: 'sending',
      subjectUserId: owner,
    });
    const [strike] = await getDb()
      .select()
      .from(copyrightStrikes)
      .where(eq(copyrightStrikes.claimId, claim.id));
    expect(strike.counterNoticeId).toBe(counter.id);
  });

  it('restores the files on the date, once, and not a moment sooner', async () => {
    const { claim, counter, file } = await disputed();
    const before = new Date((counter.reinstateAt as Date).getTime() - 1);
    expect(await reinstateCounterNotice(counter.id, before)).toBeNull();
    expect((await fileRow(file.id)).status).toBe('blocked');

    const at = new Date((counter.reinstateAt as Date).getTime() + 1);
    const [first, second] = await Promise.all([
      reinstateCounterNotice(counter.id, at),
      reinstateCounterNotice(counter.id, at),
    ]);
    expect([first, second].filter((result) => result !== null)).toHaveLength(1);
    expect(await reinstateCounterNotice(counter.id, at)).toBeNull();
    expect((await fileRow(file.id)).status).toBe('active');
    expect(await claimRow(claim.id)).toMatchObject({ state: 'reinstated' });
    expect(
      await getDb()
        .select()
        .from(blockedContentHashes)
        .where(eq(blockedContentHashes.claimId, claim.id)),
    ).toEqual([]);
    const [resolved] = await getDb()
      .select()
      .from(contentClaimCounterNotices)
      .where(eq(contentClaimCounterNotices.id, counter.id));
    expect(resolved.resolution).toBe('reinstated');
    // The same bytes cannot be removed again on a new notice.
    const again = await sendNotice([`https://cloud.oxy.so/${file.id}`]);
    expect(again.answer.body.missing).toEqual(['prior_counter_notice']);
  });

  it('keeps the content down on the claimant’s proof of suit, and the owner cannot send one', async () => {
    const { claim, counter, file, owner } = await disputed();
    const proof = (token: string) => ({
      reference: claim.reference,
      token,
      counterNoticeId: counter.id,
      court: 'U.S. District Court, E.D. Va.',
      caseNumber: '1:26-cv-01234',
      filedOn: '2026-12-15',
      statement: true,
      signature: 'Grace Hopper',
    });
    expect((await send('POST', '/content-claims/proof-of-suit', proof('guess'))).status).toBe(400);
    expect(
      (
        await send(
          'POST',
          '/content-claims/proof-of-suit',
          proof(proofOfSuitToken(claim.id, 'another-notice')),
        )
      ).status,
    ).toBe(400);

    const ok = await send(
      'POST',
      '/content-claims/proof-of-suit',
      proof(proofOfSuitToken(claim.id, counter.id)),
    );
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ reference: claim.reference, state: 'upheld' });
    // Once again is the same answer; the date passes and nothing is restored.
    expect(
      (
        await send(
          'POST',
          '/content-claims/proof-of-suit',
          proof(proofOfSuitToken(claim.id, counter.id)),
        )
      ).status,
    ).toBe(200);
    // The date passes and nothing is restored.
    expect(
      await reinstateCounterNotice(
        counter.id,
        new Date((counter.reinstateBy as Date).getTime() + 86_400_000),
      ),
    ).toBeNull();
    expect((await fileRow(file.id)).status).toBe('blocked');
    const [strike] = await getDb()
      .select()
      .from(copyrightStrikes)
      .where(eq(copyrightStrikes.claimId, claim.id));
    expect(strike).toMatchObject({ status: 'confirmed', reason: 'suit_filed' });
    const [suit] = await getDb()
      .select()
      .from(contentClaimSuitNotices)
      .where(eq(contentClaimSuitNotices.counterNoticeId, counter.id));
    expect(suit.courtCiphertext).not.toContain('Virginia');
    expect(owner).toBeDefined();
  });

  it('refuses proof of suit after the content came back', async () => {
    const { claim, counter } = await disputed();
    await reinstateCounterNotice(counter.id, new Date((counter.reinstateAt as Date).getTime() + 1));
    const late = await send('POST', '/content-claims/proof-of-suit', {
      reference: claim.reference,
      token: proofOfSuitToken(claim.id, counter.id),
      counterNoticeId: counter.id,
      court: 'A court',
      caseNumber: '1',
      filedOn: '2026-12-15',
      statement: true,
      signature: 'Grace Hopper',
    });
    expect(late.status).toBe(409);
    expect(late.body.code ?? late.body.error).toBe('PROOF_OF_SUIT_TOO_LATE');
  });
});

describe('the jury', () => {
  const gateway = (outcome: 'violation' | 'no_violation' | 'inconclusive'): DisputeGateway => ({
    open: async (submission) => {
      expect(submission.text).not.toMatch(/Grace|Owen|example\.com|Harbor Way/);
      return { id: `case-${submission.externalId}`, status: 'in_review' };
    },
    get: async (id) => ({ id, status: 'decided', outcome }),
  });

  async function disputed() {
    const owner = await account();
    const file = await publicFileOf(owner);
    const { claim } = await sendNotice([`https://cloud.oxy.so/${file.id}`]);
    mockUser = { _id: owner, isStaff: false };
    await send('POST', '/content-claims/counter-notices', {
      reference: claim.reference,
      ...notice(),
    });
    const [counter] = await getDb()
      .select()
      .from(contentClaimCounterNotices)
      .where(eq(contentClaimCounterNotices.claimId, claim.id));
    return { owner, file, claim, counter };
  }

  it('upholds the strike when it finds infringement, and the content still comes back on its date', async () => {
    const { claim, counter, file } = await disputed();
    const now = new Date();
    expect((await runJuryCaseBatch(gateway('violation'), now)).claimed).toBeGreaterThanOrEqual(1);
    const later = new Date(now.getTime() + JURY_POLL_MS + 1);
    expect((await runJuryCaseBatch(gateway('violation'), later)).decided).toBeGreaterThanOrEqual(1);

    const [strike] = await getDb()
      .select()
      .from(copyrightStrikes)
      .where(eq(copyrightStrikes.claimId, claim.id));
    expect(strike).toMatchObject({ status: 'confirmed', reason: 'jury_violation' });
    // Still blocked: the verdict did not restore anything early…
    expect((await fileRow(file.id)).status).toBe('blocked');
    // …and it does not keep it down past the statute's date.
    await reinstateCounterNotice(counter.id, new Date((counter.reinstateAt as Date).getTime() + 1));
    expect((await fileRow(file.id)).status).toBe('active');
    const claimantMail = await getDb()
      .select()
      .from(moderationMailOutbox)
      .where(eq(moderationMailOutbox.purpose, 'dmca_claimant_update'));
    expect(claimantMail.some((row) => row.bodyText.includes(claim.reference))).toBe(true);
  });

  it('reverses the strike when it finds for the owner, and moves no date', async () => {
    const { claim, counter, file } = await disputed();
    const now = new Date();
    await runJuryCaseBatch(gateway('no_violation'), now);
    await runJuryCaseBatch(gateway('no_violation'), new Date(now.getTime() + JURY_POLL_MS + 1));
    const [strike] = await getDb()
      .select()
      .from(copyrightStrikes)
      .where(eq(copyrightStrikes.claimId, claim.id));
    expect(strike).toMatchObject({ status: 'reversed', reason: 'jury_no_violation' });
    expect((await fileRow(file.id)).status).toBe('blocked');
    const [after] = await getDb()
      .select()
      .from(contentClaimCounterNotices)
      .where(eq(contentClaimCounterNotices.id, counter.id));
    expect(after.reinstateAt).toEqual(counter.reinstateAt);
  });

  it('keeps retrying when CrowdSource is unreachable and touches nothing legal', async () => {
    const { counter, file } = await disputed();
    const down: DisputeGateway = {
      open: async () => {
        throw new Error('down');
      },
      get: async () => {
        throw new Error('down');
      },
    };
    const result = await runJuryCaseBatch(down, new Date());
    expect(result.failed).toBeGreaterThanOrEqual(1);
    const [jury] = await getDb()
      .select()
      .from(moderationJuryCases)
      .where(eq(moderationJuryCases.counterNoticeId, counter.id));
    expect(jury).toMatchObject({ status: 'sending', attempts: 1 });
    await reinstateCounterNotice(counter.id, new Date((counter.reinstateAt as Date).getTime() + 1));
    expect((await fileRow(file.id)).status).toBe('active');
  });
});

describe('repeat infringers', () => {
  async function strikeFor(owner: string, status: 'confirmed' | 'pending') {
    const file = await publicFileOf(owner);
    const { claim } = await sendNotice([`https://cloud.oxy.so/${file.id}`]);
    if (status === 'confirmed') {
      await getDb()
        .update(copyrightStrikes)
        .set({ status: 'confirmed', reason: 'jury_violation', confirmedAt: new Date() })
        .where(eq(copyrightStrikes.claimId, claim.id));
    }
    return claim;
  }

  it('confirms an uncontested takedown after thirty days, never sooner', async () => {
    const owner = await account();
    const claim = await strikeFor(owner, 'pending');
    expect(await decideDueStrikes(new Date())).toBe(0);
    const thirtyOne = new Date(Date.now() + 31 * 86_400_000);
    expect(await decideDueStrikes(thirtyOne)).toBeGreaterThanOrEqual(1);
    const [strike] = await getDb()
      .select()
      .from(copyrightStrikes)
      .where(eq(copyrightStrikes.claimId, claim.id));
    expect(strike).toMatchObject({ status: 'confirmed', reason: 'uncontested' });
  });

  it('warns at two, suspends uploads at three with a statement that can be appealed, and refuses the upload', async () => {
    const owner = await account();
    await strikeFor(owner, 'confirmed');
    await strikeFor(owner, 'confirmed');
    await applyRepeatInfringerPolicy(owner);
    expect(
      (
        await getDb()
          .select()
          .from(moderationMailOutbox)
          .where(
            and(
              eq(moderationMailOutbox.toUserId, owner),
              eq(moderationMailOutbox.purpose, 'repeat_infringer_warning'),
            ),
          )
      ).length,
    ).toBe(1);
    expect(
      await getDb().select().from(accountLimitations).where(eq(accountLimitations.userId, owner)),
    ).toEqual([]);

    await strikeFor(owner, 'confirmed');
    await applyRepeatInfringerPolicy(owner);
    await applyRepeatInfringerPolicy(owner);
    const [limitation] = await getDb()
      .select()
      .from(accountLimitations)
      .where(eq(accountLimitations.userId, owner));
    expect(limitation).toMatchObject({ kind: 'upload_suspension' });
    expect(limitation.strikeIds).toHaveLength(3);
    expect(limitation.endsAt.getTime() - limitation.startsAt.getTime()).toBe(30 * 86_400_000);
    const [statement] = await getDb()
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.id, limitation.statementId as string));
    expect(statement).toMatchObject({
      restrictionType: 'account_limited',
      trigger: 'repeat_infringer',
      decisionAutomated: true,
    });
    expect(statement.contest).toMatchObject({ kind: 'jury_appeal', handler: 'oxy' });

    await expect(uploadAs(owner)).rejects.toMatchObject({
      statusCode: 403,
      code: 'ACCOUNT_UPLOAD_SUSPENDED',
    });

    // The appeal reaches a jury; a verdict for the person lifts it.
    const appealed = await appealStatement(statement.id, owner, {
      statement: 'These were my own photographs.',
    });
    await expect(appealStatement(statement.id, owner, {})).rejects.toMatchObject({
      code: 'STATEMENT_APPEAL_EXISTS',
    });
    await expect(appealStatement(statement.id, await account(), {})).rejects.toMatchObject({
      statusCode: 404,
    });
    const gw: DisputeGateway = {
      open: async (submission) => {
        expect(submission.text).toContain('own photographs');
        return { id: 'case-1', status: 'in_review' };
      },
      get: async (id) => ({ id, status: 'decided', outcome: 'no_violation' }),
    };
    const now = new Date();
    await runJuryCaseBatch(gw, now);
    await runJuryCaseBatch(gw, new Date(now.getTime() + JURY_POLL_MS + 1));
    expect(
      (
        await getDb()
          .select()
          .from(moderationJuryCases)
          .where(eq(moderationJuryCases.id, appealed.id))
      )[0].status,
    ).toBe('decided');
    expect(
      (
        await getDb().select().from(accountLimitations).where(eq(accountLimitations.userId, owner))
      )[0].liftedAt,
    ).not.toBeNull();
    await expect(uploadAs(owner)).resolves.toBeDefined();
  });
});
