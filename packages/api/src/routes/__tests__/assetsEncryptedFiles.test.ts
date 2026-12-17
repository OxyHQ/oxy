/**
 * End-to-end encrypted files (Allo's chat attachments, `utils/encryptedFiles.ts`)
 * over real `node:http`, the REAL AssetService, the REAL privacy policy and a
 * REAL Postgres; S3 is an in-memory map and the session is a fixture.
 *
 * Invariants:
 *  1. `POST /assets/upload` with `encrypted=true` stores the ciphertext private,
 *     as `application/octet-stream`, with the server's `metadata.encrypted`, and
 *     queues no renditions; any other visibility is 400.
 *  2. A caller never sets (nor removes) `metadata.encrypted` through `metadata`.
 *  3. Any SIGNED-IN person with the id reads the bytes (`/url` → `/stream`);
 *     an anonymous caller, and a blocked person, do not; the metadata route
 *     stays the owner's.
 *  4. A plain private file stays its owner's.
 *  5. An encrypted file stays private: a visibility change is 400.
 *  6. Encrypted bytes the owner already holds as a plain file are 409.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { eq } from '@oxy.so/db/drizzle';

/** The signed-in person, or '' for an anonymous caller. */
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

const mockEnqueueVariants = jest.fn((_fileId: string, _lane: unknown) => Promise.resolve());

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { _id: mockSessionUserId };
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
jest.mock('../../services/s3ServiceSingleton', () => ({ s3Service: mockS3 }));
jest.mock('../../services/variantService', () => ({
  VariantService: class {
    generateVariants = jest.fn(() => Promise.resolve());
  },
}));
jest.mock('../../queue/assetVariants.queue', () => ({
  enqueueAssetVariantGeneration: (fileId: string, lane: unknown) =>
    mockEnqueueVariants(fileId, lane),
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { blocks, files, users } from '../../db/schema';
import assetsRouter from '../assets';
import { errorHandler } from '../../middleware/errorHandler';
import fileCache from '../../utils/fileCache';
import blockCache, { restrictCache } from '../../utils/blockCache';

jest.setTimeout(60_000);

let server: http.Server;

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  raw: Buffer;
  // biome-ignore lint/suspicious/noExplicitAny: a JSON response read loosely in assertions
  body: { data?: any; error?: string; message?: string };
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
          // `/assets/:id/url` admits an anonymous caller only without a bearer.
          ...(mockSessionUserId ? { authorization: 'Bearer session' } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let parsed: Answer['body'] = {};
          if (String(res.headers['content-type'] ?? '').includes('json') && raw.length > 0) {
            parsed = JSON.parse(raw.toString('utf8'));
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, raw, body: parsed });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function upload(fields: Record<string, string>, bytes: Buffer, type = 'image/png') {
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
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="attachment"\r\nContent-Type: ${type}\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return send('POST', '/assets/upload', Buffer.concat(parts), {
    'content-type': `multipart/form-data; boundary=${boundary}`,
  });
}

function json(method: string, path: string, payload: unknown) {
  return send(method, path, Buffer.from(JSON.stringify(payload)), {
    'content-type': 'application/json',
  });
}

async function account(): Promise<string> {
  const [row] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  return row.id;
}

async function fileRow(id: string) {
  const [stored] = await getDb().select().from(files).where(eq(files.id, id));
  return stored;
}

/** The path and query of an absolute URL the API answered, to call it on this server. */
function pathOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname.replace(/^\/api/, '')}${parsed.search}`;
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/assets', assetsRouter);
  app.use(errorHandler);
  server = app.listen(0);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

beforeEach(() => {
  fileCache.clear();
  blockCache.clear();
  restrictCache.clear();
  mockEnqueueVariants.mockClear();
});

describe('POST /assets/upload with encrypted=true', () => {
  it('stores private octet-stream ciphertext marked by the server, and processes nothing', async () => {
    mockSessionUserId = await account();
    const ciphertext = randomBytes(2048);

    const answer = await upload(
      {
        encrypted: 'true',
        metadata: JSON.stringify({ encrypted: false, svg: { sanitizer: 'x' }, kind: 'photo' }),
      },
      ciphertext,
      'image/png',
    );

    expect(answer.status).toBe(200);
    expect(answer.body.data.file).toMatchObject({
      visibility: 'private',
      mime: 'application/octet-stream',
      ext: '',
      metadata: { kind: 'photo', encrypted: true },
      variants: [],
    });
    expect(answer.body.data.file.metadata).not.toHaveProperty('svg');
    const stored = await fileRow(answer.body.data.file.id);
    expect(stored).toMatchObject({
      ownerUserId: mockSessionUserId,
      visibility: 'private',
      mime: 'application/octet-stream',
      metadata: { kind: 'photo', encrypted: true },
    });
    expect(stored.storageKey.startsWith('public/')).toBe(false);
    expect(mockObjects.get(stored.storageKey)).toMatchObject({
      contentType: 'application/octet-stream',
    });
    expect(mockObjects.get(stored.storageKey)?.bytes.equals(ciphertext)).toBe(true);
    expect(mockEnqueueVariants).not.toHaveBeenCalled();
  });

  it('refuses any visibility but private (400), storing nothing', async () => {
    mockSessionUserId = await account();
    for (const visibility of ['public', 'unlisted']) {
      const answer = await upload({ encrypted: 'true', visibility }, randomBytes(64));
      expect(answer.status).toBe(400);
      expect(answer.body.error).toBe('ENCRYPTED_FILE_PRIVATE');
    }
    const answer = await upload({ encrypted: 'yes' }, randomBytes(64));
    expect(answer.status).toBe(400);
    const rows = await getDb().select().from(files).where(eq(files.ownerUserId, mockSessionUserId));
    expect(rows).toEqual([]);
  });

  it('never lets caller metadata mark a plain upload as encrypted', async () => {
    const owner = await account();
    mockSessionUserId = owner;
    const answer = await upload(
      { metadata: JSON.stringify({ encrypted: true, kind: 'photo' }) },
      randomBytes(64),
      'application/octet-stream',
    );
    expect(answer.status).toBe(200);
    expect(answer.body.data.file.metadata).toEqual({ kind: 'photo' });

    // Still the owner's alone.
    mockSessionUserId = await account();
    expect((await send('GET', `/assets/${answer.body.data.file.id}/url`)).status).toBe(403);
    expect((await send('GET', `/assets/${answer.body.data.file.id}/stream`)).status).toBe(403);
  });

  it('answers 409 for encrypted bytes the owner already holds as a plain file', async () => {
    mockSessionUserId = await account();
    const bytes = randomBytes(128);
    expect((await upload({}, bytes, 'application/octet-stream')).status).toBe(200);
    const again = await upload({ encrypted: 'true' }, bytes);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('ENCRYPTED_FILE_CONFLICT');
  });
});

describe('reading an encrypted file', () => {
  let owner: string;
  let fileId: string;
  const ciphertext = randomBytes(512);

  beforeAll(async () => {
    owner = await account();
    mockSessionUserId = owner;
    const answer = await upload({ encrypted: 'true' }, ciphertext);
    expect(answer.status).toBe(200);
    fileId = answer.body.data.file.id;
  });

  it('gives a signed-in stranger with its id a stream URL, and the bytes behind it', async () => {
    mockSessionUserId = await account();

    const url = await send('GET', `/assets/${fileId}/url`);
    expect(url.status).toBe(200);
    expect(url.body.data.url).toContain(`/assets/${fileId}/stream?mt=`);

    const stream = await send('GET', pathOf(url.body.data.url));
    expect(stream.status).toBe(200);
    expect(stream.headers['content-type']).toBe('application/octet-stream');
    expect(stream.headers['content-disposition']).toBe('attachment');
    expect(stream.raw.equals(ciphertext)).toBe(true);

    // Its description stays the owner's.
    expect((await send('GET', `/assets/${fileId}`)).status).toBe(404);
  });

  it('refuses an anonymous caller', async () => {
    mockSessionUserId = '';
    expect((await send('GET', `/assets/${fileId}/url`)).status).toBe(401);
    expect((await send('GET', `/assets/${fileId}/stream`)).status).toBe(403);
    expect((await send('GET', `/assets/${fileId}/download`)).status).toBe(403);
  });

  it('refuses a person the owner blocked', async () => {
    const blockedId = await account();
    await getDb().insert(blocks).values({ userId: owner, blockedId });
    mockSessionUserId = blockedId;
    expect((await send('GET', `/assets/${fileId}/url`)).status).toBe(403);
    expect((await send('GET', `/assets/${fileId}/stream`)).status).toBe(403);
  });

  it('serves no renditions of ciphertext', async () => {
    mockSessionUserId = await account();
    expect((await send('GET', `/assets/${fileId}/stream?variant=thumb`)).status).toBe(404);
  });

  it('keeps it private: its owner cannot publish it', async () => {
    mockSessionUserId = owner;
    for (const visibility of ['public', 'unlisted']) {
      const answer = await json('PATCH', `/assets/${fileId}/visibility`, { visibility });
      expect(answer.status).toBe(400);
      expect(answer.body.error).toBe('ENCRYPTED_FILE_PRIVATE');
    }
    expect(await fileRow(fileId)).toMatchObject({
      visibility: 'private',
      metadata: { encrypted: true },
    });
  });
});
