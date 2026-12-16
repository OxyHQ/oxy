/**
 * Service-token media-cache scoping tests.
 *
 * Covers the federation media-cache surface added to the assets router:
 *   - POST   /assets/service/cache         (service token uploads cached media)
 *   - DELETE /assets/service/cache/:id      (service token evicts cache objects)
 *
 * Security invariants exercised:
 *   1. A service token CAN upload to the cache namespace → `{ file: { id } }`.
 *   2. An unsupported content-type is rejected with 415.
 *   3. A service token CAN delete a cache-namespace asset.
 *   4. A service token CANNOT delete a normal user-owned asset → 403.
 *   5. The existing session-only routes (POST /assets/upload, DELETE
 *      /assets/:id) still run through authMiddleware (NOT serviceAuthMiddleware)
 *      — i.e. a service token does not reach them.
 *
 * The asset service singleton, both auth middlewares, the rate limiter, and
 * the media/placeholder helpers are stubbed at the module boundary so the
 * router is exercised over real `node:http` round-trips with no S3 or DB.
 */

import express from 'express';
import http from 'http';
import type { Readable } from 'stream';
import type { AddressInfo } from 'net';
import { OxyServices } from '@oxy.so/core';

const CACHE_FILE_ID = '64c0000000000000000000ff';
const USER_FILE_ID = '64c0000000000000000000aa';
const FEDERATED_OWNER_ID = '64d0000000000000000000bb';
const LOCAL_OWNER_ID = '64e0000000000000000000cc';
/**
 * An id of the right SHAPE that names no account. The route used to reject this
 * at a `isValidObjectId` gate; it now simply matches no row and takes the same
 * "not an existing federated/local user" 403 the endpoint already gave, so the
 * absent-owner case is exercised by an absent OWNER rather than by a mock
 * returning null.
 */
const UNKNOWN_OWNER_ID = '64f0000000000000000000dd';

// A body larger than the global 1 MiB JSON/urlencoded parser limit. If C1's
// guard failed to bypass those parsers, the stream would be truncated/rejected.
const LARGE_BODY_BYTES = Math.floor(1.5 * 1024 * 1024);

const mockServiceAuthMiddleware = jest.fn();
const mockAuthMiddleware = jest.fn();
const mockOptionalAuthMiddleware = jest.fn();

const mockUploadCachedMediaStream = jest.fn();
const mockUploadFederatedMediaStream = jest.fn();
const mockUploadUserMediaStream = jest.fn();
const mockDeleteCachedMedia = jest.fn();
const mockUploadFileDirect = jest.fn();
const mockGetDeletionSummary = jest.fn();
const mockDeleteFile = jest.fn();
const mockGetFilesByIds = jest.fn();
const mockGetFile = jest.fn();
const mockFindActiveFilesBySha256 = jest.fn();
const mockGetPublicCdnUrl = jest.fn();

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (...args: unknown[]) => mockAuthMiddleware(...args),
  serviceAuthMiddleware: (...args: unknown[]) => mockServiceAuthMiddleware(...args),
}));

jest.mock('../../middleware/optionalAuth', () => ({
  optionalAuthMiddleware: (...args: unknown[]) => mockOptionalAuthMiddleware(...args),
  getUserId: () => undefined,
}));

jest.mock('../../middleware/mediaHeaders', () => ({
  mediaHeadersMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../utils/placeholders', () => ({
  generateMissingFilePlaceholder: () => '<svg/>',
  TRANSPARENT_PNG_PLACEHOLDER: '',
}));

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const mockGrantUploadAccess = jest.fn(async () => undefined);
jest.mock('../../services/fileAccessGrant.service', () => ({
  ...jest.requireActual('../../services/fileAccessGrant.service'),
  grantUploadAccess: (...args: unknown[]) => mockGrantUploadAccess(...(args as [])),
}));

jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: {
    uploadCachedMediaStream: (...args: unknown[]) => mockUploadCachedMediaStream(...args),
    uploadFederatedMediaStream: (...args: unknown[]) => mockUploadFederatedMediaStream(...args),
    // Since ADR 0043 stage 4c the route calls the detailed variant (visibility,
    // deduplicated); the file it stores is still what this mock resolves.
    uploadUserMediaStreamDetailed: async (...args: unknown[]) => ({
      file: await mockUploadUserMediaStream(...args),
      deduplicated: false,
    }),
    deleteCachedMedia: (...args: unknown[]) => mockDeleteCachedMedia(...args),
    uploadFileDirect: (...args: unknown[]) => mockUploadFileDirect(...args),
    getDeletionSummary: (...args: unknown[]) => mockGetDeletionSummary(...args),
    deleteFile: (...args: unknown[]) => mockDeleteFile(...args),
    getFilesByIds: (...args: unknown[]) => mockGetFilesByIds(...args),
    getFile: (...args: unknown[]) => mockGetFile(...args),
    findActiveFilesBySha256: (...args: unknown[]) => mockFindActiveFilesBySha256(...args),
    getPublicCdnUrl: (...args: unknown[]) => mockGetPublicCdnUrl(...args),
  },
  s3Service: {},
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema';
import assetsRouter from '../assets';
import cdnRouter from '../cdn';
import { errorHandler } from '../../middleware/errorHandler';

interface AssetMetadata {
  id: string;
  sha256: string;
  mime: string;
  size: number;
  status: string;
}

interface AssetMetadataBySha {
  sha256: string;
  id: string;
  mime: string;
  size: number;
  status: string;
  url?: string;
}

interface JsonResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: {
    data?:
      | { file?: { id?: string; sha256?: string }; message?: string }
      | AssetMetadata[]
      | AssetMetadataBySha[];
    error?: string;
    message?: string;
  };
}

async function requestRaw(
  server: http.Server,
  method: string,
  path: string,
  headers: Record<string, string>,
  payload?: Buffer,
): Promise<JsonResponse> {
  const address = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { method, host: '127.0.0.1', port: address.port, path, headers },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = raw.length > 0 ? JSON.parse(raw) : {};
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed });
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

let server: http.Server;

// Faithful replica of the production C1 guard (server.ts). The cache stream-
// upload route reads the raw request itself, so the global body parsers (and
// their 1 MiB limit) MUST be bypassed for POST to the cache path. The `/api`
// prefix strip runs after parsing in production, hence both forms are matched.
/** Mention: the declared holder of the federation media cache (`FEDERATION_MEDIA_CACHE_HOLDER_APPLICATION_IDS`). */
const MENTION_APP_ID = '6a2f851751b784a86fd0e916';
const CACHE_UPLOAD_PATH = '/assets/service/cache';
const CACHE_UPLOAD_PATH_API_PREFIXED = '/api/assets/service/cache';
const FEDERATION_UPLOAD_PATH = '/assets/service/federation';
const FEDERATION_UPLOAD_PATH_API_PREFIXED = '/api/assets/service/federation';
const USER_MEDIA_UPLOAD_PATH = '/assets/service/user-media';
const USER_MEDIA_UPLOAD_PATH_API_PREFIXED = '/api/assets/service/user-media';
function isCacheUploadRequest(req: express.Request): boolean {
  return (
    req.method === 'POST' &&
    (req.path === CACHE_UPLOAD_PATH ||
      req.path === CACHE_UPLOAD_PATH_API_PREFIXED ||
      req.path === FEDERATION_UPLOAD_PATH ||
      req.path === FEDERATION_UPLOAD_PATH_API_PREFIXED ||
      req.path === USER_MEDIA_UPLOAD_PATH ||
      req.path === USER_MEDIA_UPLOAD_PATH_API_PREFIXED)
  );
}

beforeAll((done) => {
  const app = express();
  // Mirror production exactly: both global parsers are mounted with the C1
  // guard so a POST to the cache path bypasses them and the raw request reaches
  // the route as an untouched readable stream; every other request is parsed.
  const jsonParser = express.json({ limit: '1mb' });
  const urlencodedParser = express.urlencoded({ extended: true, limit: '1mb' });
  app.use((req, res, next) => (isCacheUploadRequest(req) ? next() : jsonParser(req, res, next)));
  app.use((req, res, next) =>
    isCacheUploadRequest(req) ? next() : urlencodedParser(req, res, next),
  );
  app.use('/assets', assetsRouter);
  app.use('/cdn', cdnRouter);
  app.use(errorHandler);
  server = app.listen(0, '127.0.0.1', done);
});

beforeAll(async () => {
  await connectPostgres();
  // `users.id` is `text`, so a test supplies the ids it asserts on. The route
  // resolves the owner against these REAL rows — including `type`, which is the
  // discriminator the two endpoints differ on.
  await getDb()
    .insert(users)
    .values([
      { id: FEDERATED_OWNER_ID, color: 'teal', type: 'federated' },
      { id: LOCAL_OWNER_ID, color: 'teal', type: 'local' },
    ])
    .onConflictDoNothing();
});

afterAll(async () => {
  await closePostgres();
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  jest.clearAllMocks();

  // Default service principal: a valid service token.
  mockServiceAuthMiddleware.mockImplementation(
    (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
      req.serviceApp = {
        type: 'service',
        appId: MENTION_APP_ID,
        appName: 'mention',
        scopes: ['files:write', 'federation:write'],
      };
      next();
    },
  );
  mockGetFilesByIds.mockResolvedValue([]);
  mockFindActiveFilesBySha256.mockResolvedValue([]);
  mockGetPublicCdnUrl.mockResolvedValue(null);

  // Default user principal for session-only routes.
  mockAuthMiddleware.mockImplementation(
    (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { _id: '64b0000000000000000000aa', id: '64b0000000000000000000aa' };
      next();
    },
  );
  mockOptionalAuthMiddleware.mockImplementation((_req: unknown, _res: unknown, next: () => void) =>
    next(),
  );
});

describe('POST /assets/service/cache', () => {
  it('lets a service token upload to the cache namespace and returns { file: { id } }', async () => {
    mockUploadCachedMediaStream.mockResolvedValueOnce({ id: CACHE_FILE_ID, size: 1234 });

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/cache',
      { 'content-type': 'image/png', 'content-length': '4' },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(200);
    expect(res.body.data?.file?.id).toBe(CACHE_FILE_ID);
    expect(mockServiceAuthMiddleware).toHaveBeenCalledTimes(1);
    expect(mockUploadCachedMediaStream).toHaveBeenCalledTimes(1);
    // authMiddleware must NOT have run for this service route.
    expect(mockAuthMiddleware).not.toHaveBeenCalled();
  });

  it('refuses an application that is not a declared holder of the cache, before reading the body', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: 'another-app',
          appName: 'another',
          scopes: ['files:write', 'federation:write'],
        };
        next();
      },
    );

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/cache',
      { 'content-type': 'image/png', 'content-length': '4' },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(403);
    expect(mockUploadCachedMediaStream).not.toHaveBeenCalled();
  });

  it('requires the files:write service scope', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: MENTION_APP_ID,
          appName: 'mention',
          scopes: ['federation:write'],
        };
        next();
      },
    );

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/cache',
      { 'content-type': 'image/png', 'content-length': '4' },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(403);
    expect(mockUploadCachedMediaStream).not.toHaveBeenCalled();
  });

  it('rejects an unsupported content-type with 415 and never touches S3', async () => {
    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/cache',
      { 'content-type': 'application/pdf', 'content-length': '4' },
      Buffer.from('%PDF'),
    );

    expect(res.status).toBe(415);
    expect(mockUploadCachedMediaStream).not.toHaveBeenCalled();
  });

  it('rejects an SVG under any spelling but image/svg+xml with 415 and never touches S3', async () => {
    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/cache',
      { 'content-type': 'image/svg', 'content-length': '14' },
      Buffer.from('<svg></svg>...'),
    );

    expect(res.status).toBe(415);
    expect(mockUploadCachedMediaStream).not.toHaveBeenCalled();
  });

  it('hands an image/svg+xml upload to the pipeline, which stores it only sanitized (stage 4c)', async () => {
    await requestRaw(
      server,
      'POST',
      '/assets/service/cache',
      { 'content-type': 'image/svg+xml', 'content-length': '14' },
      Buffer.from('<svg></svg>...'),
    );

    expect(mockUploadCachedMediaStream).toHaveBeenCalledWith(
      expect.anything(),
      'image/svg+xml',
      expect.anything(),
      expect.anything(),
    );
  });

  it('streams a >1 MiB body intact through the real parser chain to the service', async () => {
    // The service stub consumes the request stream (the route hands it `req`)
    // and counts the bytes that actually arrive — proving the global 1 MiB
    // JSON/urlencoded limit did NOT truncate or reject the binary body.
    let bytesReceived = 0;
    mockUploadCachedMediaStream.mockImplementationOnce(async (source: Readable) => {
      for await (const chunk of source) {
        bytesReceived += (chunk as Buffer).length;
      }
      return { id: CACHE_FILE_ID, size: bytesReceived };
    });

    const payload = Buffer.alloc(LARGE_BODY_BYTES, 0x61);
    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/cache',
      { 'content-type': 'video/mp4', 'content-length': String(LARGE_BODY_BYTES) },
      payload,
    );

    expect(res.status).toBe(200);
    expect(res.body.data?.file?.id).toBe(CACHE_FILE_ID);
    expect(mockUploadCachedMediaStream).toHaveBeenCalledTimes(1);
    // Full payload reached the service — no truncation by the 1 MiB parser.
    expect(bytesReceived).toBe(LARGE_BODY_BYTES);
  });
});

describe('POST /assets/service/federation', () => {
  it('streams durable federated media owned by an existing federated user', async () => {
    mockUploadFederatedMediaStream.mockResolvedValueOnce({
      file: {
        id: USER_FILE_ID,
        sha256: 'a'.repeat(64),
        size: 4,
        mime: 'image/jpeg',
        visibility: 'public',
      },
      deduplicated: false,
    });

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/federation',
      {
        'content-type': 'image/jpeg',
        'content-length': '4',
        'x-owner-user-id': FEDERATED_OWNER_ID,
        'x-original-name': 'photo.jpg',
        'x-media-metadata': JSON.stringify({ remoteHost: 'example.social' }),
      },
      Buffer.from('JPEG'),
    );

    expect(res.status).toBe(200);
    expect(res.body.data?.file?.id).toBe(USER_FILE_ID);
    expect((res.body.data as { deduplicated?: boolean }).deduplicated).toBe(false);
    expect(mockUploadFederatedMediaStream).toHaveBeenCalledTimes(1);
    expect(mockUploadFederatedMediaStream.mock.calls[0][1]).toBe('image/jpeg');
    expect(mockUploadFederatedMediaStream.mock.calls[0][2]).toBe('photo.jpg');
    expect(mockUploadFederatedMediaStream.mock.calls[0][4]).toBe(FEDERATED_OWNER_ID);
    // The uploader is the TOKEN's application, passed as its own argument.
    expect(mockUploadFederatedMediaStream.mock.calls[0][5]).toBe(MENTION_APP_ID);
    expect(mockUploadFederatedMediaStream.mock.calls[0][6]).toEqual(
      expect.objectContaining({
        remoteHost: 'example.social',
        serviceAppName: 'mention',
      }),
    );
  });

  it('requires the files:write service scope', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: MENTION_APP_ID,
          appName: 'mention',
          scopes: [],
        };
        next();
      },
    );

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/federation',
      { 'content-type': 'image/png', 'content-length': '4', 'x-owner-user-id': FEDERATED_OWNER_ID },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(403);
    expect(mockUploadFederatedMediaStream).not.toHaveBeenCalled();
  });

  it('rejects owners that are not existing federated users', async () => {
    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/federation',
      { 'content-type': 'image/png', 'content-length': '4', 'x-owner-user-id': UNKNOWN_OWNER_ID },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(403);
    expect(mockUploadFederatedMediaStream).not.toHaveBeenCalled();
  });
});

describe('POST /assets/service/user-media', () => {
  it('streams durable media owned by an existing local user', async () => {
    mockUploadUserMediaStream.mockResolvedValueOnce({
      id: USER_FILE_ID,
      sha256: 'b'.repeat(64),
      size: 4,
      mime: 'image/jpeg',
      visibility: 'public',
    });

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/user-media',
      {
        'content-type': 'image/jpeg',
        'content-length': '4',
        'x-owner-user-id': LOCAL_OWNER_ID,
        'x-original-name': 'photo.jpg',
      },
      Buffer.from('JPEG'),
    );

    expect(res.status).toBe(200);
    expect(res.body.data?.file?.id).toBe(USER_FILE_ID);
    expect(mockUploadUserMediaStream).toHaveBeenCalledTimes(1);
    expect(mockUploadUserMediaStream.mock.calls[0][4]).toBe(LOCAL_OWNER_ID);
    // Public unless the caller says otherwise, and the uploading application
    // may read back what it stored for the person (ADR 0043 stage 4c).
    expect(mockUploadUserMediaStream.mock.calls[0][5]).toBe('public');
    expect(mockGrantUploadAccess).toHaveBeenCalledWith(USER_FILE_ID, MENTION_APP_ID);
  });

  it('rejects owners that are not existing local users', async () => {
    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/user-media',
      { 'content-type': 'image/png', 'content-length': '4', 'x-owner-user-id': UNKNOWN_OWNER_ID },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(403);
    expect(mockUploadUserMediaStream).not.toHaveBeenCalled();
  });

  it('requires privileged act-as authority in addition to files:write', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: 'unprivileged-app',
          appName: 'unprivileged',
          scopes: ['files:write'],
        };
        next();
      },
    );

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/user-media',
      { 'content-type': 'image/png', 'content-length': '4', 'x-owner-user-id': LOCAL_OWNER_ID },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(403);
    expect(mockUploadUserMediaStream).not.toHaveBeenCalled();
  });

  it('requires the files:write service scope', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: MENTION_APP_ID,
          appName: 'mention',
          scopes: ['federation:write'],
        };
        next();
      },
    );

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/user-media',
      { 'content-type': 'image/png', 'content-length': '4', 'x-owner-user-id': LOCAL_OWNER_ID },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(403);
    expect(mockUploadUserMediaStream).not.toHaveBeenCalled();
  });

  it('accepts the narrow files:user-media:write scope alone (Oxy Move), with no federation:write', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: 'move-app',
          appName: 'Oxy Move',
          tier: 'internal',
          scopes: ['files:user-media:write'],
        };
        next();
      },
    );
    mockUploadUserMediaStream.mockResolvedValueOnce({
      id: USER_FILE_ID,
      sha256: 'c'.repeat(64),
      size: 4,
      mime: 'image/png',
      visibility: 'public',
    });

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/user-media',
      { 'content-type': 'image/png', 'content-length': '4', 'x-owner-user-id': LOCAL_OWNER_ID },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(200);
    expect(mockUploadUserMediaStream).toHaveBeenCalledTimes(1);
    expect(mockUploadUserMediaStream.mock.calls[0][4]).toBe(LOCAL_OWNER_ID);
  });

  it('still refuses files:write alone, even from an internal-tier app', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: 'move-app',
          appName: 'Oxy Move',
          tier: 'internal',
          scopes: ['files:write'],
        };
        next();
      },
    );

    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/user-media',
      { 'content-type': 'image/png', 'content-length': '4', 'x-owner-user-id': LOCAL_OWNER_ID },
      Buffer.from('PNG!'),
    );

    expect(res.status).toBe(403);
    expect(mockUploadUserMediaStream).not.toHaveBeenCalled();
  });

  it('rejects an SVG under any spelling but image/svg+xml with 415 and never touches S3', async () => {
    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/user-media',
      {
        'content-type': 'image/svg',
        'content-length': '14',
        'x-owner-user-id': LOCAL_OWNER_ID,
      },
      Buffer.from('<svg></svg>...'),
    );

    expect(res.status).toBe(415);
    expect(mockUploadUserMediaStream).not.toHaveBeenCalled();
  });

  it('streams a >1 MiB body intact through the real parser chain to the service', async () => {
    let bytesReceived = 0;
    mockUploadUserMediaStream.mockImplementationOnce(async (source: Readable) => {
      for await (const chunk of source) {
        bytesReceived += (chunk as Buffer).length;
      }
      return { id: USER_FILE_ID, size: bytesReceived };
    });

    const payload = Buffer.alloc(LARGE_BODY_BYTES, 0x61);
    const res = await requestRaw(
      server,
      'POST',
      '/assets/service/user-media',
      {
        'content-type': 'video/mp4',
        'content-length': String(LARGE_BODY_BYTES),
        'x-owner-user-id': LOCAL_OWNER_ID,
      },
      payload,
    );

    expect(res.status).toBe(200);
    expect(res.body.data?.file?.id).toBe(USER_FILE_ID);
    expect(mockUploadUserMediaStream).toHaveBeenCalledTimes(1);
    expect(bytesReceived).toBe(LARGE_BODY_BYTES);
  });
});

describe('DELETE /assets/service/cache/:id', () => {
  it('lets a service token delete a cache-namespace asset', async () => {
    mockDeleteCachedMedia.mockResolvedValueOnce({ deleted: true, outOfScope: false });

    const res = await requestRaw(server, 'DELETE', `/assets/service/cache/${CACHE_FILE_ID}`, {});

    expect(res.status).toBe(200);
    expect(mockDeleteCachedMedia).toHaveBeenCalledWith(CACHE_FILE_ID);
    expect(mockAuthMiddleware).not.toHaveBeenCalled();
  });

  it('requires the federation:write service scope', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: MENTION_APP_ID,
          appName: 'mention',
          scopes: ['files:write'],
        };
        next();
      },
    );

    const res = await requestRaw(server, 'DELETE', `/assets/service/cache/${CACHE_FILE_ID}`, {});

    expect(res.status).toBe(403);
    expect(mockDeleteCachedMedia).not.toHaveBeenCalled();
  });

  it('refuses to delete a normal user-owned asset (out of scope) with 403', async () => {
    mockDeleteCachedMedia.mockResolvedValueOnce({ deleted: false, outOfScope: true });

    const res = await requestRaw(server, 'DELETE', `/assets/service/cache/${USER_FILE_ID}`, {});

    expect(res.status).toBe(403);
    // Crucially the user-facing deleteFile path is never reached.
    expect(mockDeleteFile).not.toHaveBeenCalled();
  });

  it('returns 404 when the cache asset does not exist', async () => {
    mockDeleteCachedMedia.mockResolvedValueOnce({ deleted: false, outOfScope: false });

    const res = await requestRaw(server, 'DELETE', `/assets/service/cache/${CACHE_FILE_ID}`, {});

    expect(res.status).toBe(404);
  });
});

describe('POST /assets/service/by-ids', () => {
  function postByIds(ids: string[]): Promise<JsonResponse> {
    const payload = Buffer.from(JSON.stringify({ ids }));
    return requestRaw(
      server,
      'POST',
      '/assets/service/by-ids',
      { 'content-type': 'application/json', 'content-length': String(payload.length) },
      payload,
    );
  }

  // Service principal carrying the files:read scope this route requires (the
  // shared default principal only carries files:write/federation:write).
  function grantFilesReadOnce(): void {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: MENTION_APP_ID,
          appName: 'mention',
          scopes: ['files:read', 'files:write', 'federation:write'],
        };
        next();
      },
    );
  }

  /**
   * WHETHER A VIDEO HAS AN ADAPTIVE LADDER IS THE ONE THING A PLAYER CANNOT GUESS.
   *
   * The `?variant=hls_master` URL is derivable from the id, so a consumer with no
   * way to ask built it unconditionally and handed it to a player. Transcoding is
   * asynchronous and per-rendition failures are swallowed, so for many videos the
   * ladder is simply not there — and the player found out by failing: 403 on the
   * manifest, a playback error, a fallback to the progressive original, once per
   * video per play. `hlsReadyAt` is the answer to that question and nothing more:
   * one timestamp, never the variant list, which stays storage-private.
   */
  it('names the owner only to verified own authority, never external tier branding', async () => {
    const rows = [
      {
        id: CACHE_FILE_ID,
        sha256: 'a'.repeat(64),
        mime: 'image/png',
        size: 1,
        status: 'active',
        ownerUserId: 'owner-1',
      },
      {
        id: USER_FILE_ID,
        sha256: 'b'.repeat(64),
        mime: 'image/png',
        size: 1,
        status: 'active',
        ownerUserId: null,
      },
    ];
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: MENTION_APP_ID,
          appName: 'mention',
          authority: 'first_party',
          tier: 'internal',
        };
        next();
      },
    );
    mockGetFilesByIds.mockResolvedValueOnce(rows);
    const internal = await postByIds([CACHE_FILE_ID, USER_FILE_ID]);
    expect(internal.status).toBe(200);
    expect(
      internal.body.data.map((dto: { ownerUserId?: string | null }) => dto.ownerUserId),
    ).toEqual(['owner-1', null]);

    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: 'third-party',
          appName: 'x',
          authority: 'external',
          tier: 'internal',
          scopes: ['files:read'],
        };
        next();
      },
    );
    mockGetFilesByIds.mockResolvedValueOnce(rows);
    const external = await postByIds([CACHE_FILE_ID, USER_FILE_ID]);
    expect(external.status).toBe(200);
    for (const dto of external.body.data) expect(dto).not.toHaveProperty('ownerUserId');
  });

  it('reports hlsReadyAt when the ladder finished transcoding', async () => {
    grantFilesReadOnce();
    const readyAt = new Date('2026-09-08T10:00:00.000Z');
    mockGetFilesByIds.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: 'c'.repeat(64),
        mime: 'video/mp4',
        size: 4242,
        status: 'active',
        variants: [
          { type: 'poster', key: 'p', readyAt },
          { type: 'hls_master', key: 'm', readyAt },
        ],
      },
    ]);

    const res = await postByIds([CACHE_FILE_ID]);

    expect(res.status).toBe(200);
    expect(res.body.data[0].hlsReadyAt).toBe(readyAt.toISOString());
  });

  it('rejects a malformed legacy generation without exposing storage or advertising HLS', async () => {
    grantFilesReadOnce();
    const readyAt = new Date('2026-10-01T12:34:56.789Z');
    const file = {
      id: CACHE_FILE_ID,
      sha256: 'c'.repeat(64),
      mime: 'video/mp4',
      size: 4242,
      status: 'active',
      visibility: 'public',
      metadata: {
        media: { width: 1080, height: 1920 },
        video: { codec: 'h264', audioCodec: 'aac' },
      },
      variants: [
        { type: 'hls_master', key: 'secret/master', readyAt },
        { type: 'hls_360p', key: 'secret/tier', width: 640, height: 360, readyAt },
      ],
    };
    mockGetFilesByIds.mockResolvedValueOnce([file]);
    const res = await postByIds([CACHE_FILE_ID]);
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({
      id: CACHE_FILE_ID,
      hlsRejectedReadyAt: readyAt.toISOString(),
      // The probe named an audio codec: the bit, never the codec itself.
      hasAudio: true,
    });
    expect(res.body.data[0]).not.toHaveProperty('hlsReadyAt');
    expect(res.body.data[0]).not.toHaveProperty('variants');
    expect(res.body.data[0]).not.toHaveProperty('metadata');
    expect(JSON.stringify(res.body)).not.toContain('secret');

    // A consumer's older T1 revision still resolves current rejected T2; it
    // must be allowed to clear observed T1 <= T2 using a guarded write.
    mockGetFile.mockResolvedValue(file);
    const target = 'https://cloud.oxy.so/variants/current-malformed/hls_master.m3u8';
    mockGetPublicCdnUrl.mockResolvedValue(target);
    const stale = await requestRaw(
      server,
      'GET',
      `/cdn/${file.id}?variant=hls_master&revision=2026-09-01T00%3A00%3A00.000Z`,
      {},
    );
    expect(stale.status).toBe(302);
    expect(stale.headers.location).toBe(target);
    expect(stale.headers['cache-control']).toBe('no-store');
  });

  it('reports a video’s audio tracks by index, and nothing of where their renditions are stored', async () => {
    grantFilesReadOnce();
    const readyAt = new Date('2026-12-16T10:00:00.000Z');
    mockGetFilesByIds.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: 'c'.repeat(64),
        mime: 'video/mp4',
        size: 4242,
        status: 'active',
        visibility: 'public',
        metadata: {
          video: {
            codec: 'h264',
            audioCodec: 'aac',
            audioTracks: [
              { index: 0, language: 'en', title: 'English', default: true, channels: 6 },
              { index: 1, language: 'es', title: 'Español', default: false, channels: 2 },
              { index: 2, language: 'en', title: 'English (audio description)', default: false },
            ],
          },
        },
        variants: [
          { type: 'hls_master', key: 'secret/master', readyAt },
          { type: 'hls_audio_0', key: 'secret/a0', readyAt },
          { type: 'hls_audio_1', key: 'secret/a1', readyAt },
        ],
      },
    ]);

    const res = await postByIds([CACHE_FILE_ID]);

    expect(res.status).toBe(200);
    expect(res.body.data[0].audioTracks).toEqual([
      { index: 0, language: 'en', label: 'English', default: true, inMaster: true },
      { index: 1, language: 'es', label: 'Español', default: false, inMaster: true },
      // Not ready yet: reported, but not in the master.
      {
        index: 2,
        language: 'en',
        label: 'English (audio description)',
        default: false,
        inMaster: false,
      },
    ]);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  it('reports no audio tracks for a video that has none recorded', async () => {
    grantFilesReadOnce();
    mockGetFilesByIds.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: 'c'.repeat(64),
        mime: 'video/mp4',
        size: 4242,
        status: 'active',
        visibility: 'public',
        metadata: { video: { codec: 'h264' } },
        variants: [],
      },
    ]);

    const res = await postByIds([CACHE_FILE_ID]);

    expect(res.status).toBe(200);
    expect(res.body.data[0]).not.toHaveProperty('audioTracks');
  });

  it('uses the metadata timestamp unchanged through the SDK and CDN revision contract', async () => {
    const oxy = new OxyServices({ baseURL: 'https://api.oxy.so' });
    const file = {
      id: CACHE_FILE_ID,
      sha256: 'c'.repeat(64),
      mime: 'video/mp4',
      size: 4242,
      status: 'active',
      visibility: 'public',
      // This processing stamp is deliberately DIFFERENT from the ready master.
      metadata: { video: { transcodedAt: '2026-10-23T10:14:15.120Z' } },
      variants: [
        {
          type: 'hls_master',
          key: 'generation-one',
          readyAt: new Date('2026-10-23T10:14:15.123Z'),
        },
      ],
    };
    mockGetFile.mockResolvedValue(file);
    let previousUrl: URL | undefined;
    for (const readyAt of ['2026-10-23T10:14:15.123Z', '2026-10-23T10:15:16.456Z']) {
      file.variants[0].readyAt = new Date(readyAt);
      grantFilesReadOnce();
      mockGetFilesByIds.mockResolvedValueOnce([file]);
      const metadata = await postByIds([file.id]);
      expect(metadata.status).toBe(200);
      const hlsReadyAt = metadata.body.data[0].hlsReadyAt;
      expect(hlsReadyAt).toBe(readyAt);
      const url = new URL(
        oxy.assets.publicUrl(file.id, 'hls_master', undefined, { revision: hlsReadyAt }),
      );
      const target = `https://cloud.oxy.so/variants/${readyAt}/hls_master.m3u8`;
      mockGetPublicCdnUrl.mockResolvedValue(target);
      const response = await requestRaw(server, 'GET', `/cdn${url.pathname}${url.search}`, {});
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(target);
      expect(response.headers['cache-control']).toBe(
        'public, max-age=3600, stale-while-revalidate=86400',
      );
      if (previousUrl) {
        expect(url.href).not.toBe(previousUrl.href);
        const stale = await requestRaw(
          server,
          'GET',
          `/cdn${previousUrl.pathname}${previousUrl.search}`,
          {},
        );
        expect(stale.status).toBe(302);
        expect(stale.headers.location).toBe(target);
        expect(stale.headers['cache-control']).toBe('no-store');
      }
      previousUrl = url;
    }
  });

  it('omits hlsReadyAt for a ladder that was started but never finished', async () => {
    // A variant row with no `readyAt` is a transcode that began, not one that
    // succeeded — the same test the service applies before it will serve one.
    // Reporting it ready is exactly the 403 this field exists to prevent.
    grantFilesReadOnce();
    mockGetFilesByIds.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: 'd'.repeat(64),
        mime: 'video/mp4',
        size: 4242,
        status: 'active',
        variants: [{ type: 'hls_master', key: 'm', readyAt: null }],
      },
    ]);

    const res = await postByIds([CACHE_FILE_ID]);

    expect(res.status).toBe(200);
    expect(res.body.data[0]).not.toHaveProperty('hlsReadyAt');
  });

  it('omits hlsReadyAt for a video with no ladder at all, and for an image', async () => {
    grantFilesReadOnce();
    mockGetFilesByIds.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: 'e'.repeat(64),
        mime: 'video/mp4',
        size: 1,
        status: 'active',
        variants: [{ type: 'poster', key: 'p', readyAt: new Date() }],
      },
      {
        id: USER_FILE_ID,
        sha256: 'f'.repeat(64),
        mime: 'image/png',
        size: 1,
        status: 'active',
        variants: [{ type: 'thumb', key: 't', readyAt: new Date() }],
      },
    ]);

    const res = await postByIds([CACHE_FILE_ID, USER_FILE_ID]);

    expect(res.status).toBe(200);
    for (const dto of res.body.data) {
      expect(dto).not.toHaveProperty('hlsReadyAt');
    }
  });

  it('still never leaks the variant list itself', async () => {
    // The floor under the three above: `hlsReadyAt` is one bit of playability,
    // and adding it must not turn this endpoint into a storage-key oracle.
    grantFilesReadOnce();
    mockGetFilesByIds.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: 'a'.repeat(64),
        mime: 'video/mp4',
        size: 1,
        status: 'active',
        variants: [
          {
            type: 'hls_master',
            key: 'public/variants/2026/09/aa/secret/hls_master.m3u8',
            readyAt: new Date(),
          },
        ],
      },
    ]);

    const res = await postByIds([CACHE_FILE_ID]);

    expect(res.body.data[0]).not.toHaveProperty('variants');
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  it('returns metadata-only DTOs for known ids and omits deleted ones', async () => {
    grantFilesReadOnce();
    mockGetFilesByIds.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: 'a'.repeat(64),
        mime: 'image/png',
        size: 1234,
        status: 'active',
        metadata: {
          image: { width: 800, height: 600 },
          media: { width: 800, height: 600, orientation: 'landscape', aspectRatio: 800 / 600 },
        },
        variants: [{ type: 'thumb', key: 'k', width: 256, height: 192 }],
        // Fields below must NOT leak into the response.
        storageKey: 'public/content/2026/06/aa/secret.png',
        ownerUserId: 'owner-1',
        links: [{ app: 'mention' }],
      },
      {
        id: USER_FILE_ID,
        sha256: 'b'.repeat(64),
        mime: 'video/mp4',
        size: 9999,
        status: 'deleted',
      },
    ]);

    const res = await postByIds([CACHE_FILE_ID, USER_FILE_ID]);

    expect(res.status).toBe(200);
    expect(mockServiceAuthMiddleware).toHaveBeenCalledTimes(1);
    expect(mockAuthMiddleware).not.toHaveBeenCalled();
    expect(mockGetFilesByIds).toHaveBeenCalledWith([CACHE_FILE_ID, USER_FILE_ID]);

    const data = res.body.data as AssetMetadata[];
    expect(Array.isArray(data)).toBe(true);
    // Deleted id is omitted.
    expect(data).toHaveLength(1);
    expect(data[0]).toEqual({
      id: CACHE_FILE_ID,
      sha256: 'a'.repeat(64),
      mime: 'image/png',
      size: 1234,
      status: 'active',
      width: 800,
      height: 600,
      orientation: 'landscape',
      aspectRatio: 800 / 600,
    });
    // Metadata-only contract: no bytes/url/owner/links/storageKey; variants not exposed.
    expect(Object.keys(data[0]).sort()).toEqual(
      [
        'aspectRatio',
        'height',
        'id',
        'mime',
        'orientation',
        'sha256',
        'size',
        'status',
        'width',
      ].sort(),
    );
  });

  it('omits unknown ids (no whole-batch 404)', async () => {
    grantFilesReadOnce();
    // Only one of the two requested ids resolves to a live file.
    mockGetFilesByIds.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: 'c'.repeat(64),
        mime: 'image/jpeg',
        size: 42,
        status: 'active',
      },
    ]);

    const res = await postByIds([CACHE_FILE_ID, USER_FILE_ID]);

    expect(res.status).toBe(200);
    const data = res.body.data as AssetMetadata[];
    expect(data).toHaveLength(1);
    expect(data[0].id).toBe(CACHE_FILE_ID);
  });

  it('requires the files:read service scope', async () => {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: MENTION_APP_ID,
          appName: 'mention',
          scopes: ['files:write', 'federation:write'],
        };
        next();
      },
    );

    const res = await postByIds([CACHE_FILE_ID]);

    expect(res.status).toBe(403);
    expect(mockGetFilesByIds).not.toHaveBeenCalled();
  });

  it('rejects an empty ids array with 400', async () => {
    const res = await postByIds([]);

    expect(res.status).toBe(400);
    expect(mockGetFilesByIds).not.toHaveBeenCalled();
  });

  it('rejects more than 100 ids with 400', async () => {
    const ids = Array.from(
      { length: 101 },
      (_v, i) => `64c00000000000000000${String(i).padStart(4, '0')}`,
    );

    const res = await postByIds(ids);

    expect(res.status).toBe(400);
    expect(mockGetFilesByIds).not.toHaveBeenCalled();
  });
});

describe('POST /assets/service/by-sha256', () => {
  const SHA_PUBLIC = 'a'.repeat(64);
  const SHA_PRIVATE = 'b'.repeat(64);
  const SHA_UNKNOWN = 'c'.repeat(64);
  const CDN_URL = `https://cloud.oxy.so/content/2026/06/aa/${'a'.repeat(8)}.png`;

  function postBySha(
    sha256s: string[],
    extra: Record<string, unknown> = {},
  ): Promise<JsonResponse> {
    const payload = Buffer.from(JSON.stringify({ sha256s, ...extra }));
    return requestRaw(
      server,
      'POST',
      '/assets/service/by-sha256',
      { 'content-type': 'application/json', 'content-length': String(payload.length) },
      payload,
    );
  }

  // Service principal carrying the files:read scope this route requires (the
  // shared default principal only carries files:write/federation:write).
  function grantFilesReadOnce(): void {
    mockServiceAuthMiddleware.mockImplementationOnce(
      (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
        req.serviceApp = {
          type: 'service',
          appId: MENTION_APP_ID,
          appName: 'mention',
          scopes: ['files:read', 'files:write', 'federation:write'],
        };
        next();
      },
    );
  }

  it('resolves a known public sha to metadata + CDN url, and a private sha without url', async () => {
    grantFilesReadOnce();
    const publicFile = {
      id: CACHE_FILE_ID,
      sha256: SHA_PUBLIC,
      mime: 'image/png',
      size: 1234,
      status: 'active',
      visibility: 'public',
      // Fields below must NOT leak into the response.
      storageKey: 'public/content/2026/06/aa/secret.png',
      ownerUserId: 'owner-1',
      links: [{ app: 'mention' }],
      variants: [{ type: 'thumb', key: 'k' }],
    };
    const privateFile = {
      id: USER_FILE_ID,
      sha256: SHA_PRIVATE,
      mime: 'video/mp4',
      size: 9999,
      status: 'active',
      visibility: 'private',
      storageKey: 'content/2026/06/bb/secret.mp4',
    };
    mockFindActiveFilesBySha256.mockResolvedValueOnce([publicFile, privateFile]);
    // Public asset → CDN-reachable url; private asset → null (omit url).
    mockGetPublicCdnUrl.mockImplementation(async (file: { visibility?: string }) =>
      file.visibility === 'public' ? CDN_URL : null,
    );

    const res = await postBySha([SHA_PUBLIC, SHA_PRIVATE]);

    expect(res.status).toBe(200);
    expect(mockServiceAuthMiddleware).toHaveBeenCalledTimes(1);
    expect(mockAuthMiddleware).not.toHaveBeenCalled();
    // Legacy, unscoped: no owner is passed through.
    expect(mockFindActiveFilesBySha256).toHaveBeenCalledWith([SHA_PUBLIC, SHA_PRIVATE], {
      ownerUserId: undefined,
    });

    const data = res.body.data as AssetMetadataBySha[];
    expect(Array.isArray(data)).toBe(true);
    expect(data).toHaveLength(2);

    const bySha = Object.fromEntries(data.map((d) => [d.sha256, d]));
    expect(bySha[SHA_PUBLIC]).toEqual({
      sha256: SHA_PUBLIC,
      id: CACHE_FILE_ID,
      mime: 'image/png',
      size: 1234,
      status: 'active',
      url: CDN_URL,
    });
    // Private asset: identical shape minus url.
    expect(bySha[SHA_PRIVATE]).toEqual({
      sha256: SHA_PRIVATE,
      id: USER_FILE_ID,
      mime: 'video/mp4',
      size: 9999,
      status: 'active',
    });
    expect(bySha[SHA_PRIVATE].url).toBeUndefined();
    // Metadata-only contract: no owner/links/variants/storageKey leak.
    expect(Object.keys(bySha[SHA_PUBLIC]).sort()).toEqual([
      'id',
      'mime',
      'sha256',
      'size',
      'status',
      'url',
    ]);
  });

  it("passes ownerUserId through, so each hash resolves to THAT account's own row", async () => {
    grantFilesReadOnce();
    mockFindActiveFilesBySha256.mockResolvedValueOnce([]);

    const res = await postBySha([SHA_PUBLIC], { ownerUserId: 'owner-42' });

    expect(res.status).toBe(200);
    expect(mockFindActiveFilesBySha256).toHaveBeenCalledWith([SHA_PUBLIC], {
      ownerUserId: 'owner-42',
    });
  });
  it('does not 500 the batch when one hash CDN resolution throws', async () => {
    grantFilesReadOnce();
    const publicFile = {
      id: CACHE_FILE_ID,
      sha256: SHA_PUBLIC,
      mime: 'image/png',
      size: 1234,
      status: 'active',
      visibility: 'public',
    };
    const brokenFile = {
      id: USER_FILE_ID,
      sha256: SHA_PRIVATE,
      mime: 'image/jpeg',
      size: 5678,
      status: 'active',
      visibility: 'public',
    };
    mockFindActiveFilesBySha256.mockResolvedValueOnce([publicFile, brokenFile]);
    mockGetPublicCdnUrl.mockImplementation(async (file: { sha256?: string }) => {
      if (file.sha256 === SHA_PRIVATE) {
        throw new Error('Failed to download buffer from S3: NoSuchKey');
      }
      return CDN_URL;
    });

    const res = await postBySha([SHA_PUBLIC, SHA_PRIVATE]);

    expect(res.status).toBe(200);
    const data = res.body.data as AssetMetadataBySha[];
    expect(data).toHaveLength(2);

    const bySha = Object.fromEntries(data.map((d) => [d.sha256, d]));
    expect(bySha[SHA_PUBLIC].url).toBe(CDN_URL);
    expect(bySha[SHA_PRIVATE].url).toBeUndefined();
    expect(bySha[SHA_PRIVATE]).toEqual(
      expect.objectContaining({
        sha256: SHA_PRIVATE,
        id: USER_FILE_ID,
        mime: 'image/jpeg',
        size: 5678,
        status: 'active',
      }),
    );
  });

  it('omits unknown hashes (no whole-batch 404)', async () => {
    grantFilesReadOnce();
    // Only one of the two requested hashes resolves to a live file.
    mockFindActiveFilesBySha256.mockResolvedValueOnce([
      {
        id: CACHE_FILE_ID,
        sha256: SHA_PUBLIC,
        mime: 'image/jpeg',
        size: 42,
        status: 'active',
        visibility: 'private',
      },
    ]);

    const res = await postBySha([SHA_PUBLIC, SHA_UNKNOWN]);

    expect(res.status).toBe(200);
    const data = res.body.data as AssetMetadataBySha[];
    expect(data).toHaveLength(1);
    expect(data[0].sha256).toBe(SHA_PUBLIC);
  });

  it('requires the files:read service scope', async () => {
    // Default principal lacks files:read.
    const res = await postBySha([SHA_PUBLIC]);

    expect(res.status).toBe(403);
    expect(mockFindActiveFilesBySha256).not.toHaveBeenCalled();
  });

  it('rejects an empty sha256s array with 400', async () => {
    const res = await postBySha([]);

    expect(res.status).toBe(400);
    expect(mockFindActiveFilesBySha256).not.toHaveBeenCalled();
  });

  it('rejects more than 100 hashes with 400', async () => {
    const shas = Array.from({ length: 101 }, (_v, i) => i.toString(16).padStart(64, '0'));

    const res = await postBySha(shas);

    expect(res.status).toBe(400);
    expect(mockFindActiveFilesBySha256).not.toHaveBeenCalled();
  });

  it('rejects a non-hex digest with 400', async () => {
    grantFilesReadOnce();
    const res = await postBySha(['not-a-valid-sha']);

    expect(res.status).toBe(400);
    expect(mockFindActiveFilesBySha256).not.toHaveBeenCalled();
  });
});

describe('existing session-only routes are unchanged', () => {
  it('POST /assets/upload runs through authMiddleware, not serviceAuthMiddleware', async () => {
    // The session-only multipart upload route is wired to authMiddleware. We
    // assert the auth middleware that fronts it is authMiddleware by sending a
    // request and confirming serviceAuthMiddleware never fires for it.
    mockAuthMiddleware.mockImplementationOnce(
      (_req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
        res.status(401).json({ error: 'Authentication required' });
      },
    );

    const res = await requestRaw(
      server,
      'POST',
      '/assets/upload',
      { 'content-type': 'application/json', 'content-length': '2' },
      Buffer.from('{}'),
    );

    expect(res.status).toBe(401);
    expect(mockAuthMiddleware).toHaveBeenCalledTimes(1);
    expect(mockServiceAuthMiddleware).not.toHaveBeenCalled();
  });

  it('DELETE /assets/:id runs through authMiddleware, not serviceAuthMiddleware', async () => {
    mockAuthMiddleware.mockImplementationOnce(
      (_req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
        res.status(401).json({ error: 'Authentication required' });
      },
    );

    const res = await requestRaw(server, 'DELETE', `/assets/${USER_FILE_ID}`, {});

    expect(res.status).toBe(401);
    expect(mockAuthMiddleware).toHaveBeenCalledTimes(1);
    expect(mockServiceAuthMiddleware).not.toHaveBeenCalled();
  });
});
