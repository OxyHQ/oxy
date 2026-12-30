/**
 * An application limiting its OWN files to some countries (`PUT /assets/service/user-media/:id/countries`,
 * docs/engineering/file-country-restriction.md), over real `node:http`, the real routes and a REAL Postgres.
 * Stubbed: the service credential (an Oxy application the test picks), the account it acts for, the rate
 * limiters and S3 (an in-memory store that keeps user metadata).
 *
 *  1. The original, every rendition and every HLS segment of a file carry `geo-allow`, with the restriction
 *     recorded as an `allow` record of the application.
 *  2. Only an application's OWN content account's files: not a person's, not another application's, not a
 *     file the account does not own, and not by an application that does not act for the account.
 *  3. A new list replaces the old; the same list writes nothing; clearing removes the marker, but never an
 *     authority's `geo-block` standing on the same bytes.
 *  4. A rendition ready after the objects were marked is marked by the sweep, segments included.
 */

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { and, eq } from '@oxy.so/db/drizzle';

const mockObjects = new Map<string, Buffer>();
const mockMetadata = new Map<string, Record<string, string>>();
const mockS3 = {
  setObjectMetadata: jest.fn(async (key: string, changes: Record<string, string | null>) => {
    const before = JSON.stringify(mockMetadata.get(key) ?? {});
    const next = { ...(mockMetadata.get(key) ?? {}) };
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) delete next[name];
      else next[name] = value;
    }
    mockMetadata.set(key, next);
    return JSON.stringify(next) === before ? 'unchanged' : 'changed';
  }),
  downloadBuffer: jest.fn(async (key: string) => {
    const bytes = mockObjects.get(key);
    if (!bytes) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    return bytes;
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
  copyFile: jest.fn(async () => undefined),
  deleteFile: jest.fn(async () => undefined),
  listFiles: jest.fn(async () => []),
  getPresignedUploadUrl: jest.fn(async (key: string) => `https://signed.example/${key}`),
  getPresignedDownloadUrl: jest.fn(async (key: string) => `https://signed.example/${key}`),
  getObjectStreamRange: jest.fn(async (key: string) => {
    const bytes = mockObjects.get(key);
    if (!bytes) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    return { body: Readable.from([bytes]), contentLength: bytes.length, statusCode: 200 };
  }),
};

/** The credential of each request: the application the test is calling as. */
const mockServiceApp: { current: Record<string, unknown> | null } = { current: null };
jest.mock('../../middleware/auth', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
  serviceAuthMiddleware: (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
    req.serviceApp = mockServiceApp.current ?? undefined;
    next();
  },
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
  getMediaViewerUserId: () => undefined,
}));
/**
 * ADR 0066 is tested where it lives (`firstPartyDelegation.db.test.ts`): here an application acts for
 * the account it names in `x-oxy-user-id`, as one with `oxy:files` declared does.
 */
jest.mock('../../middleware/firstPartyRequester', () => ({
  firstPartyRequesterFor: async (req: { headers: Record<string, string | undefined> }) => {
    const subject = req.headers['x-oxy-user-id'];
    return subject ? { principalAccountId: 'operator', subjectAccountId: subject } : undefined;
  },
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

/** The edge purge: every URL asked of Cloudflare, in the order asked. */
const mockPurged: string[] = [];
jest.mock('../../services/cdnInvalidation', () => ({
  getCdnInvalidationQueue: () => ({
    enabled: true,
    purgeUrls: async (urls: string[]) => {
      mockPurged.push(...urls);
    },
    enqueuePath: () => undefined,
    enqueueDeletedKey: () => undefined,
  }),
  flushCdnInvalidations: async () => undefined,
}));

/** The application's content accounts, filled in as the test creates them. */
const mockContentAccounts: string[] = [];
const FILM_APP = 'film-app-0000000000000001';
const OTHER_APP = 'other-app-000000000000002';
jest.mock('../../scripts/seedOxyApplicationsSpecs', () => {
  const actual = jest.requireActual('../../scripts/seedOxyApplicationsSpecs');
  return {
    ...actual,
    SEED_APPS: [
      ...actual.SEED_APPS,
      {
        id: 'film-app-0000000000000001',
        type: 'first_party',
        contentAccountIds: mockContentAccounts,
      },
      { id: 'other-app-000000000000002', type: 'first_party' },
    ],
  };
});

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { fileGeoRestrictions, files, fileVariants, users } from '../../db/schema';
import { errorHandler } from '../../middleware/errorHandler';
import { assetService } from '../../services/assetServiceSingleton';
import {
  geoAllowValue,
  geoBlockValue,
  geoMarkers,
  reconcileApplicationGeoRestrictions,
  recordFileGeoRestrictions,
  applyGeoRestrictions,
} from '../../services/legalModeration/fileGeoRestrictions';
import fileCache from '../../utils/fileCache';
import assetsRouter from '../assets';

jest.setTimeout(120_000);

let server: http.Server;

interface Answer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: a JSON response read loosely in assertions
  body: any;
}

function send(
  method: string,
  path: string,
  options: { payload?: unknown; actingFor?: string; app?: string | null } = {},
): Promise<Answer> {
  mockServiceApp.current =
    options.app === null
      ? null
      : { appId: options.app ?? FILM_APP, authority: 'first_party', scopes: [] };
  const address = server.address() as AddressInfo;
  const body = options.payload === undefined ? undefined : JSON.stringify(options.payload);
  const headers: Record<string, string | number> = {};
  if (body) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(body);
  }
  if (options.actingFor) {
    headers['x-oxy-user-id'] = options.actingFor;
    headers['x-owner-user-id'] = options.actingFor;
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      { method, host: '127.0.0.1', port: address.port, path, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = raw;
          try {
            parsed = raw ? JSON.parse(raw) : {};
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function account(contentOf?: boolean): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({
      color: 'teal',
      username: `u${randomBytes(5).toString('hex')}`,
      email: `${randomBytes(5).toString('hex')}@example.com`,
    })
    .returning({ id: users.id });
  if (contentOf) mockContentAccounts.push(row.id);
  return row.id;
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const video = () => Buffer.concat([Buffer.from('fake-mp4'), randomBytes(48)]);

/** A public file of `owner` with its original, an mp4 rendition and an HLS ladder (playlist + segments). */
async function publicFilm(
  owner: string,
  options: { visibility?: 'public' | 'private'; bytes?: Buffer; segments?: number } = {},
) {
  const bytes = options.bytes ?? video();
  const sha = sha256(bytes);
  const visibility = options.visibility ?? 'public';
  const prefix = visibility === 'public' ? 'public/' : '';
  const storageKey = `${prefix}content/2026/10/${sha.slice(0, 2)}/${sha}.mp4`;
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256: sha,
      size: bytes.length,
      mime: 'video/mp4',
      ext: 'mp4',
      ownerUserId: owner,
      visibility,
      status: 'active',
      storageKey,
      originalName: 'film.mp4',
      metadata: {},
    })
    .returning();
  mockObjects.set(storageKey, bytes);
  const dir = `${prefix}variants/2026/10/${sha.slice(0, 2)}/${sha}`;
  await addRendition(row.id, dir, '720p', options.segments ?? 3, new Date('2026-12-01T00:00:00Z'));
  await getDb()
    .insert(fileVariants)
    .values({
      fileId: row.id,
      type: 'poster',
      key: `${dir}/poster.jpg`,
      readyAt: new Date('2026-12-01T00:00:00Z'),
    });
  mockObjects.set(`${dir}/poster.jpg`, Buffer.from('jpg'));
  return { id: row.id, sha, storageKey, dir };
}

/** One HLS rung: its rendition row, its playlist and its segments (not rows: the playlist records them). */
async function addRendition(
  fileId: string,
  dir: string,
  rung: string,
  segments: number,
  readyAt: Date,
) {
  const names = Array.from(
    { length: segments },
    (_, index) => `segment_${rung}_${String(index).padStart(3, '0')}.ts`,
  );
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    ...names.flatMap((name) => ['#EXTINF:2.0,', name]),
  ]
    .concat('#EXT-X-ENDLIST')
    .join('\n');
  mockObjects.set(`${dir}/hls_${rung}.m3u8`, Buffer.from(playlist));
  for (const name of names) mockObjects.set(`${dir}/${name}`, Buffer.from('ts'));
  await getDb()
    .insert(fileVariants)
    .values({ fileId, type: `hls_${rung}`, key: `${dir}/hls_${rung}.m3u8`, readyAt });
  return names.map((name) => `${dir}/${name}`);
}

function markerOf(key: string): Record<string, string> {
  return mockMetadata.get(key) ?? {};
}

async function keysOf(film: { storageKey: string; dir: string }, segments: number) {
  return [
    film.storageKey,
    `${film.dir}/poster.jpg`,
    `${film.dir}/hls_720p.m3u8`,
    ...Array.from(
      { length: segments },
      (_, index) => `${film.dir}/segment_720p_${String(index).padStart(3, '0')}.ts`,
    ),
  ];
}

beforeAll(async () => {
  process.env.DEVICE_ID_SALT ??= 'test-device-id-salt-that-is-long-enough-000';
  process.env.ASSET_CDN_URL = 'https://cloud.oxy.so';
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/assets', assetsRouter);
  app.use(errorHandler);
  server = app.listen(0);
});

afterAll(async () => {
  await assetService.settleStoragePurges();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePostgres();
});

beforeEach(async () => {
  await getDb().delete(fileGeoRestrictions);
  fileCache.clear();
  mockServiceApp.current = null;
  mockMetadata.clear();
  mockPurged.length = 0;
  mockS3.setObjectMetadata.mockClear();
});

describe('what the objects carry', () => {
  it('computes the markers: blocks unite, allow lists intersect, nobody left means everywhere refused', () => {
    expect(geoBlockValue([])).toBeNull();
    expect(geoAllowValue([])).toBeNull();
    expect(geoAllowValue([{ kind: 'block', countries: ['DE'] }])).toBeNull();
    expect(geoAllowValue([{ kind: 'allow', countries: ['US', 'CA'] }])).toBe('CA,US');
    expect(
      geoAllowValue([
        { kind: 'allow', countries: ['US', 'CA'] },
        { kind: 'allow', countries: ['CA', 'MX'] },
      ]),
    ).toBe('CA');
    expect(geoMarkers([{ kind: 'allow', countries: ['US'] }])).toEqual({
      block: null,
      allow: 'US',
    });
    expect(
      geoMarkers([
        { kind: 'allow', countries: ['US'] },
        { kind: 'block', countries: ['DE'] },
      ]),
    ).toEqual({ block: 'DE', allow: 'US' });
    expect(
      geoMarkers([
        { kind: 'allow', countries: ['US'] },
        { kind: 'allow', countries: ['CA'] },
      ]),
    ).toEqual({ block: '*', allow: null });
    expect(
      geoMarkers([
        { kind: 'allow', countries: ['US'] },
        { kind: 'block', countries: ['*'] },
      ]),
    ).toEqual({ block: '*', allow: null });
  });
});

describe('PUT /assets/service/user-media/:id/countries', () => {
  it('marks the original, every rendition and every HLS segment, and records the limit as the application’s', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { segments: 4 });

    const answer = await send('PUT', `/assets/service/user-media/${film.id}/countries`, {
      actingFor: owner,
      payload: { allowedCountries: ['us', 'CA', 'us'] },
    });

    expect(answer.status).toBe(200);
    expect(answer.body.data ?? answer.body).toMatchObject({
      id: film.id,
      allowedCountries: ['CA', 'US'],
      applied: true,
    });
    for (const key of await keysOf(film, 4))
      expect(markerOf(key)).toEqual({ 'geo-allow': 'CA,US' });
    const [row] = await getDb()
      .select()
      .from(fileGeoRestrictions)
      .where(eq(fileGeoRestrictions.fileId, film.id));
    expect(row).toMatchObject({
      kind: 'allow',
      countries: ['CA', 'US'],
      sourceType: 'application',
      sourceId: FILM_APP,
      liftedAt: null,
    });
    expect(row.appliedAt).not.toBeNull();

    const read = await send('GET', `/assets/service/user-media/${film.id}/countries`, {
      actingFor: owner,
    });
    expect(read.body.data ?? read.body).toMatchObject({
      allowedCountries: ['CA', 'US'],
      applied: true,
    });
  });

  it('replaces the list it set before, and writes nothing for the same list', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { segments: 2 });
    const path = `/assets/service/user-media/${film.id}/countries`;
    await send('PUT', path, { actingFor: owner, payload: { allowedCountries: ['US'] } });

    mockS3.setObjectMetadata.mockClear();
    const same = await send('PUT', path, {
      actingFor: owner,
      payload: { allowedCountries: ['US'] },
    });
    expect(same.status).toBe(200);
    expect(mockS3.setObjectMetadata).not.toHaveBeenCalled();

    const changed = await send('PUT', path, {
      actingFor: owner,
      payload: { allowedCountries: ['ES', 'US'] },
    });
    expect((changed.body.data ?? changed.body).allowedCountries).toEqual(['ES', 'US']);
    for (const key of await keysOf(film, 2)) expect(markerOf(key)['geo-allow']).toBe('ES,US');
    const rows = await getDb()
      .select()
      .from(fileGeoRestrictions)
      .where(eq(fileGeoRestrictions.fileId, film.id));
    expect(rows).toHaveLength(1);
  });

  it('refuses a list that names no country, a pseudo-country, a worldwide mark, an unassigned or a malformed code', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner);
    const path = `/assets/service/user-media/${film.id}/countries`;
    for (const allowedCountries of [
      [],
      ['XX'],
      ['xx'],
      ['T1'],
      ['*'],
      ['USA'],
      ['U'],
      ['UK'],
      ['AA'],
      'US',
    ]) {
      const answer = await send('PUT', path, { actingFor: owner, payload: { allowedCountries } });
      expect(answer.status).toBe(400);
    }
    expect((await send('PUT', path, { actingFor: owner, payload: {} })).status).toBe(400);
    expect(mockS3.setObjectMetadata).not.toHaveBeenCalled();
    expect(
      await getDb()
        .select()
        .from(fileGeoRestrictions)
        .where(eq(fileGeoRestrictions.fileId, film.id)),
    ).toHaveLength(0);
  });

  it('leaves a private file unmarked (nothing of it is on the CDN) and says there is nothing to wait for', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { visibility: 'private' });
    const answer = await send('PUT', `/assets/service/user-media/${film.id}/countries`, {
      actingFor: owner,
      payload: { allowedCountries: ['US'] },
    });
    expect(answer.status).toBe(200);
    expect(mockS3.setObjectMetadata).not.toHaveBeenCalled();
    expect((answer.body.data ?? answer.body).applied).toBe(true);
  });
});

describe('an application can only limit its own files', () => {
  it('refuses an account that is not a content account of the application (a person’s files)', async () => {
    const person = await account(false);
    const film = await publicFilm(person);
    const answer = await send('PUT', `/assets/service/user-media/${film.id}/countries`, {
      actingFor: person,
      payload: { allowedCountries: ['US'] },
    });
    expect(answer.status).toBe(403);
    expect(mockS3.setObjectMetadata).not.toHaveBeenCalled();
    expect(
      await getDb()
        .select()
        .from(fileGeoRestrictions)
        .where(eq(fileGeoRestrictions.fileId, film.id)),
    ).toHaveLength(0);
  });

  it('refuses another application’s content account', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner);
    const answer = await send('PUT', `/assets/service/user-media/${film.id}/countries`, {
      actingFor: owner,
      app: OTHER_APP,
      payload: { allowedCountries: ['US'] },
    });
    expect(answer.status).toBe(403);
    expect(mockS3.setObjectMetadata).not.toHaveBeenCalled();
  });

  it('answers 404 for a file the content account does not own, and marks nothing', async () => {
    const owner = await account(true);
    const stranger = await account(false);
    const strangers = await publicFilm(stranger);
    const answer = await send('PUT', `/assets/service/user-media/${strangers.id}/countries`, {
      actingFor: owner,
      payload: { allowedCountries: ['US'] },
    });
    expect(answer.status).toBe(404);
    for (const key of await keysOf(strangers, 3)) expect(markerOf(key)).toEqual({});
    expect(
      await getDb()
        .select()
        .from(fileGeoRestrictions)
        .where(eq(fileGeoRestrictions.fileId, strangers.id)),
    ).toHaveLength(0);
    for (const method of ['GET', 'DELETE']) {
      expect(
        (
          await send(method, `/assets/service/user-media/${strangers.id}/countries`, {
            actingFor: owner,
          })
        ).status,
      ).toBe(404);
    }
    expect(
      (
        await send('PUT', '/assets/service/user-media/does-not-exist/countries', {
          actingFor: owner,
          payload: { allowedCountries: ['US'] },
        })
      ).status,
    ).toBe(404);
  });

  it('refuses a call that does not act for the account named as owner, and one with no credential', async () => {
    const owner = await account(true);
    const other = await account(true);
    const film = await publicFilm(owner);
    const path = `/assets/service/user-media/${film.id}/countries`;
    const body = { allowedCountries: ['US'] };

    // Acting for one account while naming another as the owner.
    const crossed = await send('PUT', path, { actingFor: other, payload: body });
    expect(crossed.status).toBe(404); // `other` is a content account, but the file is not its own
    const unnamed = await send('PUT', path, { payload: body });
    expect(unnamed.status).toBe(400);

    mockServiceApp.current = null;
    const address = server.address() as AddressInfo;
    const bare = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          method: 'PUT',
          host: '127.0.0.1',
          port: address.port,
          path,
          headers: {
            'content-type': 'application/json',
            'x-oxy-user-id': owner,
            'x-owner-user-id': owner,
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
    expect(bare).toBe(403);
    for (const key of await keysOf(film, 3)) expect(markerOf(key)).toEqual({});
  });

  it('refuses a third-party credential even for a content account', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner);
    mockServiceApp.current = { appId: FILM_APP, authority: 'third_party', scopes: ['files:write'] };
    const address = server.address() as AddressInfo;
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          method: 'PUT',
          host: '127.0.0.1',
          port: address.port,
          path: `/assets/service/user-media/${film.id}/countries`,
          headers: {
            'content-type': 'application/json',
            'x-oxy-user-id': owner,
            'x-owner-user-id': owner,
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      // `send` would reset the credential: this call keeps the third-party one.
      req.end(JSON.stringify({ allowedCountries: ['US'] }));
    });
    expect(status).toBe(403);
    for (const key of await keysOf(film, 3)) expect(markerOf(key)).toEqual({});
  });
});

describe('DELETE /assets/service/user-media/:id/countries', () => {
  it('removes the marker from every object and lifts the record; doing it again is harmless', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { segments: 3 });
    const path = `/assets/service/user-media/${film.id}/countries`;
    await send('PUT', path, { actingFor: owner, payload: { allowedCountries: ['US'] } });

    const cleared = await send('DELETE', path, { actingFor: owner });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data ?? cleared.body).toMatchObject({
      allowedCountries: null,
      applied: true,
    });
    for (const key of await keysOf(film, 3)) expect(markerOf(key)).toEqual({});
    const [row] = await getDb()
      .select()
      .from(fileGeoRestrictions)
      .where(eq(fileGeoRestrictions.fileId, film.id));
    expect(row.liftedAt).not.toBeNull();

    expect((await send('DELETE', path, { actingFor: owner })).status).toBe(200);

    // And it can be limited again afterwards.
    const again = await send('PUT', path, {
      actingFor: owner,
      payload: { allowedCountries: ['CA'] },
    });
    expect((again.body.data ?? again.body).allowedCountries).toEqual(['CA']);
    for (const key of await keysOf(film, 3)) expect(markerOf(key)).toEqual({ 'geo-allow': 'CA' });
  });

  it('never lifts an authority’s block that stands on the same bytes', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { segments: 2 });
    await recordFileGeoRestrictions(getDb(), {
      fileIds: [film.id],
      countries: ['DE'],
      sourceType: 'authority_order',
      sourceId: 'order-1',
    });
    const path = `/assets/service/user-media/${film.id}/countries`;
    await send('PUT', path, { actingFor: owner, payload: { allowedCountries: ['US'] } });
    for (const key of await keysOf(film, 2)) {
      expect(markerOf(key)).toEqual({ 'geo-block': 'DE', 'geo-allow': 'US' });
    }
    await send('DELETE', path, { actingFor: owner });
    for (const key of await keysOf(film, 2)) expect(markerOf(key)).toEqual({ 'geo-block': 'DE' });
  });

  it('keeps an application’s limit when an authority’s order is applied to the same file', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { segments: 1 });
    await send('PUT', `/assets/service/user-media/${film.id}/countries`, {
      actingFor: owner,
      payload: { allowedCountries: ['US', 'DE'] },
    });
    await recordFileGeoRestrictions(getDb(), {
      fileIds: [film.id],
      countries: ['DE'],
      sourceType: 'authority_order',
      sourceId: 'order-2',
    });
    await applyGeoRestrictions([film.id]);
    for (const key of await keysOf(film, 1)) {
      expect(markerOf(key)).toEqual({ 'geo-block': 'DE', 'geo-allow': 'DE,US' });
    }
  });
});

describe('a rendition made after the limit', () => {
  it('is marked by the sweep, segments included, and not before it is ready', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { segments: 2 });
    const path = `/assets/service/user-media/${film.id}/countries`;
    await send('PUT', path, { actingFor: owner, payload: { allowedCountries: ['US'] } });
    const [applied] = await getDb()
      .select({ appliedAt: fileGeoRestrictions.appliedAt })
      .from(fileGeoRestrictions)
      .where(eq(fileGeoRestrictions.fileId, film.id));

    // Nothing to do while nothing changed.
    mockS3.setObjectMetadata.mockClear();
    expect(await reconcileApplicationGeoRestrictions(new Date())).toBe(0);
    expect(mockS3.setObjectMetadata).not.toHaveBeenCalled();

    // A 1080p rung is ready after the objects were marked.
    const later = new Date((applied.appliedAt as Date).getTime() + 1000);
    const segments = await addRendition(film.id, film.dir, '1080p', 3, later);
    fileCache.clear();
    const waiting = await send('GET', path, { actingFor: owner });
    expect((waiting.body.data ?? waiting.body).applied).toBe(false);
    for (const key of [`${film.dir}/hls_1080p.m3u8`, ...segments]) {
      expect(markerOf(key)).toEqual({});
    }

    expect(await reconcileApplicationGeoRestrictions(new Date(Date.now() + 5000))).toBe(1);
    for (const key of [`${film.dir}/hls_1080p.m3u8`, ...segments]) {
      expect(markerOf(key)).toEqual({ 'geo-allow': 'US' });
    }
    const settled = await send('GET', path, { actingFor: owner });
    expect((settled.body.data ?? settled.body).applied).toBe(true);
  });

  it('is finished by the sweep when the objects were not marked at once, and when a limit was lifted', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { segments: 1 });
    const failing = mockS3.setObjectMetadata.getMockImplementation();
    mockS3.setObjectMetadata.mockRejectedValue(new Error('R2 is unavailable'));
    const path = `/assets/service/user-media/${film.id}/countries`;
    const answer = await send('PUT', path, {
      actingFor: owner,
      payload: { allowedCountries: ['US'] },
    });
    expect(answer.status).toBe(200);
    expect((answer.body.data ?? answer.body).applied).toBe(false);

    mockS3.setObjectMetadata.mockImplementation(failing as never);
    expect(await reconcileApplicationGeoRestrictions(new Date())).toBe(1);
    for (const key of await keysOf(film, 1)) expect(markerOf(key)).toEqual({ 'geo-allow': 'US' });

    // The same for the lift.
    mockS3.setObjectMetadata.mockRejectedValue(new Error('R2 is unavailable'));
    expect((await send('DELETE', path, { actingFor: owner })).status).toBe(200);
    mockS3.setObjectMetadata.mockImplementation(failing as never);
    expect(await reconcileApplicationGeoRestrictions(new Date())).toBe(1);
    for (const key of await keysOf(film, 1)) expect(markerOf(key)).toEqual({});
    expect(
      await getDb()
        .select({ appliedAt: fileGeoRestrictions.appliedAt })
        .from(fileGeoRestrictions)
        .where(and(eq(fileGeoRestrictions.fileId, film.id))),
    ).toEqual([{ appliedAt: expect.any(Date) }]);
  });

  it('does not touch the files of anyone who limited nothing', async () => {
    const owner = await account(true);
    await publicFilm(owner, { segments: 1 });
    expect(await reconcileApplicationGeoRestrictions(new Date())).toBe(0);
    expect(mockS3.setObjectMetadata).not.toHaveBeenCalled();
  });
});

describe('what the edge is told', () => {
  const urlOf = (key: string) => `https://cloud.oxy.so/${key.replace(/^public\//, '')}`;

  it('purges every edge copy of a file the first time it is marked, and only what changed after', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { segments: 2 });
    const path = `/assets/service/user-media/${film.id}/countries`;
    await send('PUT', path, { actingFor: owner, payload: { allowedCountries: ['US'] } });
    const keys = (await keysOf(film, 2)).map((key) => key.replace(/^/, ''));
    expect([...mockPurged].sort()).toEqual(keys.map(urlOf).sort());

    // A new list changes every object: every edge copy goes again.
    mockPurged.length = 0;
    await send('PUT', path, { actingFor: owner, payload: { allowedCountries: ['CA'] } });
    expect([...mockPurged].sort()).toEqual(keys.map(urlOf).sort());

    // Nothing changed: nothing purged.
    mockPurged.length = 0;
    await applyGeoRestrictions([film.id]);
    expect(mockPurged).toEqual([]);

    // Lifting changes them back: cached copies that still say "refused" are evicted.
    await send('DELETE', path, { actingFor: owner });
    expect([...mockPurged].sort()).toEqual(keys.map(urlOf).sort());
  });
});

describe('copies of the same bytes', () => {
  it('marks a rendition that only a sibling copy has, as the objects are shared', async () => {
    const owner = await account(true);
    const bytes = video();
    const film = await publicFilm(owner, { bytes, segments: 1 });
    const stranger = await account(false);
    const sibling = await publicFilm(stranger, { bytes, segments: 1 });
    // The sibling's own rendition rows name the same shared objects plus a poster of its own.
    await getDb()
      .insert(fileVariants)
      .values({
        fileId: sibling.id,
        type: 'poster_own',
        key: `${sibling.dir}/poster_own.jpg`,
        readyAt: new Date('2026-12-01T00:00:00Z'),
      });
    mockObjects.set(`${sibling.dir}/poster_own.jpg`, Buffer.from('jpg'));

    await send('PUT', `/assets/service/user-media/${film.id}/countries`, {
      actingFor: owner,
      payload: { allowedCountries: ['US'] },
    });
    expect(markerOf(`${sibling.dir}/poster_own.jpg`)).toEqual({ 'geo-allow': 'US' });
  });

  it('un-marks the surviving copy when the limited file is deleted, and lifts the record', async () => {
    const owner = await account(true);
    const bytes = video();
    const film = await publicFilm(owner, { bytes, segments: 1 });
    const stranger = await account(false);
    const survivor = await publicFilm(stranger, { bytes, segments: 1 });
    await send('PUT', `/assets/service/user-media/${film.id}/countries`, {
      actingFor: owner,
      payload: { allowedCountries: ['US'] },
    });
    expect(markerOf(survivor.storageKey)).toEqual({ 'geo-allow': 'US' });

    // The film's file is deleted (tombstoned) while the other owner keeps theirs.
    await getDb().update(files).set({ status: 'deleted' }).where(eq(files.id, film.id));
    expect(await reconcileApplicationGeoRestrictions(new Date())).toBeGreaterThan(0);
    for (const key of await keysOf(survivor, 1)) expect(markerOf(key)).toEqual({});
    const [row] = await getDb()
      .select()
      .from(fileGeoRestrictions)
      .where(eq(fileGeoRestrictions.fileId, film.id));
    expect(row.liftedAt).not.toBeNull();
  });
});

describe('a private file', () => {
  it('reports a cleared limit as settled: there is nothing on the CDN to unmark', async () => {
    const owner = await account(true);
    const film = await publicFilm(owner, { visibility: 'private' });
    const path = `/assets/service/user-media/${film.id}/countries`;
    await send('PUT', path, { actingFor: owner, payload: { allowedCountries: ['US'] } });
    const cleared = await send('DELETE', path, { actingFor: owner });
    expect(cleared.body.data ?? cleared.body).toMatchObject({
      allowedCountries: null,
      applied: true,
    });
  });
});
