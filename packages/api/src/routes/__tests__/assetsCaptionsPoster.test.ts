/**
 * The owner's caption and poster routes, and the fields `POST
 * /assets/service/by-ids` adds for a video (`services/videoCaptions.ts`).
 *
 *   GET    /assets/:id/captions
 *   PUT    /assets/:id/captions/:lang   WebVTT or SubRip, canonical language
 *   DELETE /assets/:id/captions/:lang
 *   PUT    /assets/:id/poster           { timeSec } | { imageFileId }
 *   DELETE /assets/:id/poster
 *
 * Auth and the asset service are stubbed at the module boundary; the router
 * runs over real `node:http` round-trips with no S3 or database.
 */

import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import type { FileRecord, FileVariantRecord } from '../../types/file.types';

const OWNER = 'owner-1';
const files = new Map<string, FileRecord>();

const mockSetCaption = jest.fn();
const mockDeleteCaption = jest.fn();
const mockSetPosterFromFrame = jest.fn();
const mockSetPosterFromImage = jest.fn();
const mockResetPoster = jest.fn();

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { _id: OWNER, id: OWNER };
    next();
  },
  serviceAuthMiddleware: (req: { serviceApp?: unknown }, _res: unknown, next: () => void) => {
    req.serviceApp = { appId: 'app-1', authority: 'first_party', scopes: ['files:read'] };
    next();
  },
}));

jest.mock('../../middleware/optionalAuth', () => ({
  optionalAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
  getUserId: () => undefined,
}));

jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: {
    getFile: (id: string) => Promise.resolve(files.get(id) ?? null),
    getFilesByIds: (ids: string[]) =>
      Promise.resolve(ids.map((id) => files.get(id)).filter(Boolean)),
    setCaption: (...args: unknown[]) => mockSetCaption(...args),
    deleteCaption: (...args: unknown[]) => mockDeleteCaption(...args),
    setPosterFromFrame: (...args: unknown[]) => mockSetPosterFromFrame(...args),
    setPosterFromImage: (...args: unknown[]) => mockSetPosterFromImage(...args),
    resetPoster: (...args: unknown[]) => mockResetPoster(...args),
  },
  s3Service: {},
}));

import assetsRouter from '../assets';
import { errorHandler } from '../../middleware/errorHandler';
import { MediaInputError } from '../../services/videoCaptions';

const READY = new Date('2026-12-09T10:00:00.000Z');

function variant(type: string, metadata: Record<string, unknown>): FileVariantRecord {
  return {
    id: `v-${type}`,
    fileId: 'video-1',
    type,
    key: `public/variants/2026/12/ab/x/${type}`,
    width: null,
    height: null,
    readyAt: READY,
    size: 1,
    metadata,
  };
}

function file(id: string, overrides: Partial<FileRecord> = {}): FileRecord {
  return {
    id,
    sha256: 'a'.repeat(64),
    size: 100,
    mime: 'video/mp4',
    ext: 'mp4',
    visibility: 'public',
    status: 'active',
    storageKey: `public/content/${id}`,
    ownerUserId: OWNER,
    systemOwner: null,
    ownerApplicationId: null,
    variants: [],
    links: [],
    accessGrants: [],
    ...overrides,
  } as FileRecord;
}

let server: http.Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/assets', assetsRouter);
  app.use(errorHandler);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  jest.clearAllMocks();
  files.clear();
  files.set('video-1', file('video-1'));
  files.set('image-1', file('image-1', { mime: 'image/png', ext: 'png' }));
  files.set('theirs-1', file('theirs-1', { ownerUserId: 'someone-else' }));
  mockSetCaption.mockImplementation(
    (target: FileRecord, track: { lang: string; auto: boolean }) => {
      target.variants.push(
        variant(`captions_${track.lang}`, { auto: track.auto, fileOwned: true }),
      );
      return Promise.resolve(target.variants.at(-1));
    },
  );
});

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as Record<string, any> };
}

describe('caption routes', () => {
  it('stores an SRT upload as WebVTT under the canonical language', async () => {
    const { status, json } = await call('PUT', '/assets/video-1/captions/pt-br', {
      content: '1\n00:00:01,000 --> 00:00:02,000\nOlá\n',
      format: 'srt',
      label: ' Português ',
    });

    expect(status).toBe(200);
    expect(mockSetCaption).toHaveBeenCalledWith(files.get('video-1'), {
      lang: 'pt-BR',
      label: 'Português',
      vtt: 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nOlá\n',
      auto: false,
    });
    expect(json.data.caption).toMatchObject({ lang: 'pt-BR', auto: false });
    expect(json.data.caption.url).toContain('/video-1?variant=captions_pt-BR&revision=');
  });

  it('refuses a file that is not a caption file, a bad tag, or a file that is not a video', async () => {
    expect((await call('PUT', '/assets/video-1/captions/es', { content: 'hello' })).status).toBe(
      400,
    );
    expect(
      (await call('PUT', '/assets/video-1/captions/es_ES', { content: 'WEBVTT\n' })).status,
    ).toBe(400);
    expect(
      (
        await call('PUT', '/assets/image-1/captions/es', {
          content: 'WEBVTT\n\n00:00.000 --> 00:01.000\nx\n',
        })
      ).status,
    ).toBe(400);
    expect(mockSetCaption).not.toHaveBeenCalled();
  });

  it("answers 404 for another person's file", async () => {
    const { status } = await call('PUT', '/assets/theirs-1/captions/es', {
      content: 'WEBVTT\n\n00:00.000 --> 00:01.000\nx\n',
    });
    expect(status).toBe(404);
    expect((await call('GET', '/assets/theirs-1/captions')).status).toBe(404);
  });

  it('lists and removes tracks', async () => {
    files.get('video-1')?.variants.push(variant('captions_es', { fileOwned: true }));
    const listed = await call('GET', '/assets/video-1/captions');
    expect(listed.json.data.captions).toEqual([
      expect.objectContaining({ lang: 'es', label: 'Español', auto: false }),
    ]);

    mockDeleteCaption.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await call('DELETE', '/assets/video-1/captions/es')).status).toBe(200);
    expect((await call('DELETE', '/assets/video-1/captions/es')).status).toBe(404);
  });
});

describe('poster routes', () => {
  it('picks a frame', async () => {
    mockSetPosterFromFrame.mockImplementation((target: FileRecord) => {
      target.variants.push(variant('poster', { fileOwned: true, profile: 'poster/x' }));
      return Promise.resolve(target.variants.at(-1));
    });

    const { status, json } = await call('PUT', '/assets/video-1/poster', { timeSec: 3.5 });

    expect(status).toBe(200);
    expect(mockSetPosterFromFrame).toHaveBeenCalledWith(files.get('video-1'), 3.5);
    expect(json.data.poster).toEqual({
      custom: true,
      posterRevision: READY.toISOString(),
      posterUrl: expect.stringContaining('/video-1?variant=poster&revision='),
    });
  });

  it("uses one of the owner's images, never someone else's", async () => {
    mockSetPosterFromImage.mockResolvedValue({});
    expect((await call('PUT', '/assets/video-1/poster', { imageFileId: 'image-1' })).status).toBe(
      200,
    );
    expect(mockSetPosterFromImage).toHaveBeenCalledWith(files.get('video-1'), files.get('image-1'));
    files.set('their-image', file('their-image', { mime: 'image/png', ownerUserId: 'x' }));
    expect(
      (await call('PUT', '/assets/video-1/poster', { imageFileId: 'their-image' })).status,
    ).toBe(404);
  });

  it('answers 400 for a time past the end or a malformed choice', async () => {
    mockSetPosterFromFrame.mockRejectedValue(new MediaInputError('The video is 3 seconds long'));
    expect((await call('PUT', '/assets/video-1/poster', { timeSec: 9 })).status).toBe(400);
    expect((await call('PUT', '/assets/video-1/poster', { timeSec: -1 })).status).toBe(400);
    expect(
      (await call('PUT', '/assets/video-1/poster', { timeSec: 1, imageFileId: 'image-1' })).status,
    ).toBe(400);
  });

  it('goes back to the automatic poster', async () => {
    mockResetPoster.mockResolvedValue({});
    const { status, json } = await call('DELETE', '/assets/video-1/poster');
    expect(status).toBe(200);
    expect(json.data.poster).toEqual({ custom: false });
  });
});

describe('POST /assets/service/by-ids', () => {
  it("adds a video's captions and custom poster, and nothing for a file without them", async () => {
    files
      .get('video-1')
      ?.variants.push(
        variant('captions_es', { fileOwned: true }),
        variant('poster', { fileOwned: true, profile: 'poster/x' }),
      );
    const { status, json } = await call('POST', '/assets/service/by-ids', {
      ids: ['video-1', 'image-1'],
    });

    expect(status).toBe(200);
    const byId = new Map<string, Record<string, unknown>>(
      json.data.map((entry: Record<string, unknown>) => [entry.id, entry]),
    );
    expect(byId.get('video-1')).toMatchObject({
      captions: [{ lang: 'es', label: 'Español', auto: false, readyAt: READY.toISOString() }],
      posterRevision: READY.toISOString(),
    });
    const image = byId.get('image-1') ?? {};
    expect(image).not.toHaveProperty('captions');
    expect(image).not.toHaveProperty('posterRevision');
    expect(image).not.toHaveProperty('posterUrl');
  });
});
