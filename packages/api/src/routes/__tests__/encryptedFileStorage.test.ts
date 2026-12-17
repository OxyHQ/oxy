/**
 * A person's end-to-end encrypted files by application
 * (`services/encryptedFileStorage.service.ts`) over real `node:http`, the REAL
 * AssetService and a REAL Postgres; S3 is an in-memory map and the session is
 * a fixture.
 *
 * Invariants:
 *  1. An encrypted upload records the application it came from: the
 *     registered `Origin`'s over the client's `app`; an `app` naming no
 *     application records none; a caller's `encryptedApplicationId` metadata
 *     is dropped (a large upload's: `assetsServiceLargeUpload.test.ts`).
 *  2. `GET /assets` lists neither an encrypted file nor counts it, in the
 *     library or the trash; plain files are listed as before.
 *  3. `GET /storage/usage` shows each application's encrypted files (active
 *     and in trash) as one item with the application's name, counts them in
 *     `totalUsedBytes` and in no category.
 *  4. `DELETE /storage/encrypted/:application` deletes for good only the
 *     signed-in account's encrypted files of that application: not another
 *     application's, not a plain file, not another account's;
 *     `unattributed` deletes those no application was recorded for.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { eq } from '@oxy.so/db/drizzle';

/** The signed-in person. */
let mockSessionUserId = '';

const mockObjects = new Map<string, { bytes: Buffer; contentType?: string }>();
const mockS3 = {
  uploadBuffer: jest.fn(async (key: string, bytes: Buffer, options?: { contentType?: string }) => {
    mockObjects.set(key, { bytes: Buffer.from(bytes), contentType: options?.contentType });
    return {};
  }),
  fileExists: jest.fn(async (key: string) => mockObjects.has(key)),
  headObject: jest.fn(async (key: string) => {
    const object = mockObjects.get(key);
    return object ? { size: object.bytes.length, contentType: object.contentType } : null;
  }),
  copyFile: jest.fn(async (from: string, to: string) => {
    const object = mockObjects.get(from);
    if (!object) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    mockObjects.set(to, { ...object });
  }),
  deleteFile: jest.fn(async (key: string) => {
    mockObjects.delete(key);
  }),
  listFiles: jest.fn(async () => []),
  getObjectStreamRange: jest.fn(async (key: string) => {
    const object = mockObjects.get(key);
    if (!object) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    return {
      body: Readable.from([object.bytes]),
      contentType: object.contentType,
      contentLength: object.bytes.length,
      statusCode: 200,
    };
  }),
};

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { _id: mockSessionUserId, id: mockSessionUserId };
    next();
  },
  serviceAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalAuthMiddleware: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    if (mockSessionUserId) req.user = { _id: mockSessionUserId };
    next();
  },
  getUserId: () => mockSessionUserId || undefined,
  getMediaViewerUserId: () => mockSessionUserId || undefined,
}));
jest.mock('../../middleware/operator', () => ({
  ...jest.requireActual('../../middleware/operator'),
  resolveOperatorId: async () => mockSessionUserId,
}));
jest.mock('../../middleware/mediaHeaders', () => ({
  mediaHeadersMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../utils/subscriptionPlan', () => ({
  resolveUserSubscriptionPlan: jest.fn(() => Promise.resolve('basic')),
}));
jest.mock('../../services/s3ServiceSingleton', () => ({ s3Service: mockS3 }));
jest.mock('../../services/variantService', () => ({
  VariantService: class {
    generateVariants = jest.fn(() => Promise.resolve());
  },
}));
jest.mock('../../queue/assetVariants.queue', () => ({
  enqueueAssetVariantGeneration: () => Promise.resolve(),
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications, files, users } from '../../db/schema';
import {
  applicationRecognition,
  applicationWebOrigins,
} from '../../db/schema/applicationRecognition';
import assetsRouter from '../assets';
import storageRouter from '../storage';
import { errorHandler } from '../../middleware/errorHandler';
import fileCache from '../../utils/fileCache';
import { assetService } from '../../services/assetServiceSingleton';

jest.setTimeout(60_000);

let server: http.Server;

interface Answer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: a JSON response read loosely in assertions
  body: any;
}

function send(
  method: string,
  path: string,
  body?: Buffer,
  headers: Record<string, string> = {},
): Promise<Answer> {
  const address = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method,
        host: '127.0.0.1',
        port: address.port,
        path,
        headers: {
          ...(body ? { 'content-length': String(body.length) } : {}),
          authorization: 'Bearer session',
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let parsed: unknown = {};
          if (String(res.headers['content-type'] ?? '').includes('json') && raw.length > 0) {
            parsed = JSON.parse(raw.toString('utf8'));
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function upload(
  fields: Record<string, string>,
  bytes: Buffer = randomBytes(1024),
  headers: Record<string, string> = {},
  type = 'application/octet-stream',
) {
  const boundary = `----oxy${randomBytes(8).toString('hex')}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="attachment.bin"\r\nContent-Type: ${type}\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return send('POST', '/assets/upload', Buffer.concat(parts), {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    ...headers,
  });
}

/** An encrypted upload's file id, from `app` (and `Origin` when given). */
async function encrypted(app?: string, size = 1024, origin?: string): Promise<string> {
  const answer = await upload(
    { encrypted: 'true', ...(app ? { app } : {}) },
    randomBytes(size),
    origin ? { origin } : {},
  );
  expect(answer.status).toBe(200);
  return answer.body.data.file.id;
}

/** A plain private upload's file id. */
async function plain(size = 512): Promise<string> {
  const answer = await upload({ visibility: 'private' }, randomBytes(size), {}, 'text/plain');
  expect(answer.status).toBe(200);
  return answer.body.data.file.id;
}

async function account(): Promise<string> {
  const [row] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  return row.id;
}

async function application(name: string, origin?: string): Promise<string> {
  const [row] = await getDb()
    .insert(applications)
    .values({ name, ownerAccountId: await account(), type: 'first_party' })
    .returning({ id: applications.id });
  if (origin) {
    await getDb().insert(applicationRecognition).values({ applicationId: row.id });
    await getDb().insert(applicationWebOrigins).values({ origin, applicationId: row.id });
  }
  return row.id;
}

async function fileRow(id: string) {
  const [stored] = await getDb().select().from(files).where(eq(files.id, id));
  return stored;
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/assets', assetsRouter);
  app.use('/storage', storageRouter);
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
});

describe('which application an encrypted upload came from', () => {
  it('records the client-named application, the registered Origin over it, and none for an unknown one', async () => {
    mockSessionUserId = await account();
    const allo = await application(`Allo-${randomBytes(3).toString('hex')}`);
    const originHost = `https://chat-${randomBytes(4).toString('hex')}.example`;
    const mention = await application(`Mention-${randomBytes(3).toString('hex')}`, originHost);

    const named = await fileRow(await encrypted(allo));
    expect(named.metadata).toMatchObject({ encrypted: true, encryptedApplicationId: allo });

    const fromOrigin = await fileRow(await encrypted(allo, 1024, originHost));
    expect(fromOrigin.metadata).toMatchObject({ encryptedApplicationId: mention });

    const unknown = await fileRow(await encrypted('no-such-application'));
    expect(unknown.metadata).toMatchObject({ encrypted: true });
    expect(unknown.metadata).not.toHaveProperty('encryptedApplicationId');
  });

  it("drops a caller's own encryptedApplicationId, on encrypted and plain uploads", async () => {
    mockSessionUserId = await account();
    const forged = JSON.stringify({ encryptedApplicationId: 'forged', kind: 'photo' });

    const sealed = await upload({ encrypted: 'true', metadata: forged });
    expect(sealed.status).toBe(200);
    expect((await fileRow(sealed.body.data.file.id)).metadata).not.toHaveProperty(
      'encryptedApplicationId',
    );

    const open = await upload({ visibility: 'private', metadata: forged });
    expect(open.status).toBe(200);
    expect((await fileRow(open.body.data.file.id)).metadata).not.toHaveProperty(
      'encryptedApplicationId',
    );
  });
});

describe('GET /assets leaves encrypted files out', () => {
  it('lists and counts only the plain files, in the library and the trash', async () => {
    mockSessionUserId = await account();
    const allo = await application(`Allo-${randomBytes(3).toString('hex')}`);
    const kept = await plain();
    const trashed = await plain();
    const sealed = await encrypted(allo);
    const sealedInTrash = await encrypted(allo);
    expect((await send('POST', `/assets/${trashed}/trash`)).status).toBe(200);
    await getDb()
      .update(files)
      .set({ status: 'trash', trashedAt: new Date() })
      .where(eq(files.id, sealedInTrash));

    const library = await send('GET', '/assets');
    expect(library.status).toBe(200);
    expect(library.body.data.files.map((file: { id: string }) => file.id)).toEqual([kept]);
    expect(library.body.data.total).toBe(1);

    const trash = await send('GET', '/assets?status=trash');
    expect(trash.body.data.files.map((file: { id: string }) => file.id)).toEqual([trashed]);
    expect(trash.body.data.total).toBe(1);

    const notInUse = await send('GET', '/assets?inUse=false');
    expect(notInUse.body.data.files.map((file: { id: string }) => file.id)).toEqual([kept]);
    expect(sealed).toBeTruthy();
  });
});

describe('GET /storage/usage groups encrypted files by application', () => {
  it('one item per application with its name and bytes, in the total and in no category', async () => {
    mockSessionUserId = await account();
    const alloName = `Allo-${randomBytes(3).toString('hex')}`;
    const allo = await application(alloName);
    const notes = await application(`Notes-${randomBytes(3).toString('hex')}`);
    await plain(500);
    await encrypted(allo, 3000);
    const inTrash = await encrypted(allo, 2000);
    await getDb()
      .update(files)
      .set({ status: 'trash', trashedAt: new Date() })
      .where(eq(files.id, inTrash));
    await encrypted(notes, 1500);
    await encrypted(undefined, 700);

    const usage = await send('GET', '/storage/usage');
    expect(usage.status).toBe(200);
    expect(usage.body.encryptedFiles).toEqual([
      { applicationId: allo, name: alloName, icon: null, bytes: 5000, count: 2 },
      expect.objectContaining({ applicationId: notes, bytes: 1500, count: 1 }),
      { applicationId: null, name: null, icon: null, bytes: 700, count: 1 },
    ]);
    // The plain file is a document; the encrypted ones are in no category.
    expect(usage.body.categories.documents).toEqual({ bytes: 500, count: 1 });
    expect(usage.body.totalUsedBytes).toBe(500 + 5000 + 1500 + 700);
  });

  it('an account without encrypted files has none', async () => {
    mockSessionUserId = await account();
    await plain(100);
    const usage = await send('GET', '/storage/usage');
    expect(usage.body.encryptedFiles).toEqual([]);
    expect(usage.body.totalUsedBytes).toBe(100);
  });
});

describe('DELETE /storage/encrypted/:application', () => {
  it("deletes only this account's encrypted files of that application, for good", async () => {
    const other = await account();
    mockSessionUserId = other;
    const allo = await application(`Allo-${randomBytes(3).toString('hex')}`);
    const notes = await application(`Notes-${randomBytes(3).toString('hex')}`);
    const othersAllo = await encrypted(allo);

    mockSessionUserId = await account();
    const mine = [await encrypted(allo), await encrypted(allo)];
    const mineInTrash = await encrypted(allo);
    await getDb()
      .update(files)
      .set({ status: 'trash', trashedAt: new Date() })
      .where(eq(files.id, mineInTrash));
    const myNotes = await encrypted(notes);
    const myUnattributed = await encrypted();
    const myPlain = await plain();

    const freed = await send('DELETE', `/storage/encrypted/${allo}`);
    expect(freed.status).toBe(200);
    expect(freed.body).toEqual({
      applicationId: allo,
      deletedCount: 3,
      deletedBytes: 3 * 1024,
      hasMore: false,
    });
    await assetService.settleStoragePurges();

    for (const id of [...mine, mineInTrash]) {
      expect((await fileRow(id)).status).toBe('deleted');
    }
    for (const id of [myNotes, myUnattributed, myPlain, othersAllo]) {
      expect((await fileRow(id)).status).toBe('active');
    }

    const usage = await send('GET', '/storage/usage');
    expect(
      usage.body.encryptedFiles.map((item: { applicationId: string | null }) => item.applicationId),
    ).toEqual([notes, null]);

    const unattributed = await send('DELETE', '/storage/encrypted/unattributed');
    expect(unattributed.body).toMatchObject({ applicationId: null, deletedCount: 1 });
    expect((await fileRow(myUnattributed)).status).toBe('deleted');
    expect((await fileRow(myNotes)).status).toBe('active');
    expect((await fileRow(myPlain)).status).toBe('active');

    // Again: nothing left of that application, nothing else touched.
    const again = await send('DELETE', `/storage/encrypted/${allo}`);
    expect(again.body).toMatchObject({ deletedCount: 0, hasMore: false });
    expect((await fileRow(othersAllo)).status).toBe('active');
  });

  it('works in batches, saying when more are left', async () => {
    mockSessionUserId = await account();
    const allo = await application(`Allo-${randomBytes(3).toString('hex')}`);
    const ids = [await encrypted(allo), await encrypted(allo), await encrypted(allo)];

    const first = await assetService.freeEncryptedStorage(mockSessionUserId, allo, 2);
    expect(first).toEqual({ deletedCount: 2, deletedBytes: 2048, hasMore: true });
    const second = await assetService.freeEncryptedStorage(mockSessionUserId, allo, 2);
    expect(second).toEqual({ deletedCount: 1, deletedBytes: 1024, hasMore: false });
    await assetService.settleStoragePurges();
    for (const id of ids) expect((await fileRow(id)).status).toBe('deleted');
  });
});
