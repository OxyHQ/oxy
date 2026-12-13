/**
 * A video's ladder is published rung by rung: playable as soon as its smallest
 * rung is stored, finished only when all are. Real ffmpeg and a real Postgres;
 * the bucket is a map.
 */

import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema';
import { resolveVideoHlsReadiness } from '../../utils/videoHlsReadiness';
import {
  findFileById,
  findVariantTwin,
  insertFile,
  updateFile,
  upsertVariant,
} from '../fileRepository';
import type { S3Service } from '../s3Service';
import { HLS_SEGMENT_UPLOAD_CONCURRENCY, VariantService } from '../variantService';
import { hasCurrentVideoRenditions, VIDEO_RENDITION_PROFILE } from '../video-renditions';

jest.mock('../cdnInvalidation', () => ({
  getCdnInvalidationQueue: () => ({ enqueuePath: () => {} }),
}));

jest.setTimeout(120_000);

let directory: string;
/** Long enough for more segments than one batch of uploads holds. */
let source: string;

beforeAll(async () => {
  await connectPostgres();
  directory = await mkdtemp(path.join(tmpdir(), 'oxy-progressive-'));
  source = path.join(directory, 'source.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=5:duration=44',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-y',
    source,
  ]);
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
  await closePostgres();
});

async function video(): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const sha256 = randomBytes(32).toString('hex');
  const file = await insertFile({
    sha256,
    mime: 'video/mp4',
    ext: 'mp4',
    size: 1_000,
    status: 'active',
    visibility: 'public',
    storageKey: `public/content/${sha256}`,
    ownerUserId: owner.id,
  });
  return file.id;
}

/** A bucket in memory. `onUpload` runs before an object is stored and may throw. */
function bucket(onUpload: (key: string) => Promise<void> | void = () => {}) {
  const objects = new Map<string, Buffer>();
  let uploading = 0;
  let peak = 0;
  const store = {
    downloadFile: async (_key: string, destination: string) => {
      await copyFile(source, destination);
    },
    uploadFile: async (key: string, file: string) => {
      peak = Math.max(peak, ++uploading);
      try {
        await onUpload(key);
        await new Promise((resolve) => setTimeout(resolve, 5));
        objects.set(key, await readFile(file));
      } finally {
        uploading -= 1;
      }
    },
    uploadBuffer: async (key: string, data: Buffer) => {
      await onUpload(key);
      objects.set(key, data);
    },
    fileExists: async (key: string) => objects.has(key),
    deleteFile: async (key: string) => {
      objects.delete(key);
    },
  } as unknown as S3Service;
  return { objects, store, peakUploads: () => peak };
}

/** What a player would get for the file right now: each listed rung and its segments. */
async function playable(id: string, objects: Map<string, Buffer>) {
  const file = await findFileById(id);
  const master = file?.variants.find((variant) => variant.type === 'hls_master' && variant.readyAt);
  if (!file || !master) return null;
  const directoryOf = (key: string) => key.slice(0, key.lastIndexOf('/') + 1);
  const uris = (key: string) =>
    String(objects.get(key))
      .split('\n')
      .filter((line) => line && !line.startsWith('#'));
  const rungs = uris(master.key).map((name) => {
    const playlist = directoryOf(master.key) + name;
    const segments = uris(playlist);
    expect(segments.length).toBeGreaterThan(0);
    for (const segment of segments) expect(objects.has(directoryOf(playlist) + segment)).toBe(true);
    return name;
  });
  return { rungs, master, file };
}

const rungOf = (key: string) => /segment_(\d+p)_/.exec(key)?.[1];

it('is playable with the smallest rung while the next one is still being made', async () => {
  const id = await video();
  let seen: Awaited<ReturnType<typeof playable>> = null;
  const { objects, store, peakUploads } = bucket(async (key) => {
    if (rungOf(key) === '720p' && !seen) seen = await playable(id, objects);
  });

  await new VariantService(store).generateVariants(id);

  const early = seen as unknown as NonNullable<Awaited<ReturnType<typeof playable>>>;
  expect(early.rungs).toEqual(['hls_360p.m3u8']);
  expect(resolveVideoHlsReadiness(early.file).hlsReadyAt).toBeDefined();
  expect(early.file.metadata?.media).toMatchObject({ width: 1280, height: 720, durationSec: 44 });
  // Playable is not finished: nothing may take it for the whole set.
  expect(hasCurrentVideoRenditions(early.file)).toBe(false);

  const done = await playable(id, objects);
  expect(done?.rungs).toEqual(['hls_360p.m3u8', 'hls_720p.m3u8']);
  expect(done && hasCurrentVideoRenditions(done.file)).toBe(true);
  // A new object for the new list: the partial one is cached as immutable.
  expect(done?.master.key).not.toBe(early.master.key);
  expect(String(objects.get(early.master.key))).not.toContain('hls_720p');
  expect(
    Date.parse(resolveVideoHlsReadiness(done?.file ?? early.file).hlsReadyAt ?? ''),
  ).toBeGreaterThan(Date.parse(resolveVideoHlsReadiness(early.file).hlsReadyAt ?? ''));
  // 22 segments a rung, uploaded side by side and no more than the bound.
  expect(peakUploads()).toBeGreaterThan(1);
  expect(peakUploads()).toBeLessThanOrEqual(HLS_SEGMENT_UPLOAD_CONCURRENCY);
});

it('keeps the published rung when a later one fails, and resumes without encoding it again', async () => {
  const id = await video();
  let failing = true;
  const uploaded: string[] = [];
  const { objects, store } = bucket((key) => {
    uploaded.push(key);
    if (failing && rungOf(key) === '720p') throw new Error('storage unavailable');
  });
  const service = new VariantService(store);

  await expect(service.generateVariants(id)).rejects.toThrow('storage unavailable');

  const left = await playable(id, objects);
  expect(left?.rungs).toEqual(['hls_360p.m3u8']);
  expect(left && hasCurrentVideoRenditions(left.file)).toBe(false);
  // Another file with these bytes must not take over half a ladder.
  const twinOf = left?.file;
  expect(
    await findVariantTwin(twinOf?.sha256 ?? '', 'another-file', 'public', VIDEO_RENDITION_PROFILE),
  ).toBeNull();

  failing = false;
  uploaded.length = 0;
  await service.generateVariants(id);

  const done = await playable(id, objects);
  expect(done?.rungs).toEqual(['hls_360p.m3u8', 'hls_720p.m3u8']);
  expect(done && hasCurrentVideoRenditions(done.file)).toBe(true);
  // Nothing of the finished rung was made or stored again, and it stayed where it was.
  expect(uploaded.filter((key) => rungOf(key) === '360p' || key.endsWith('/360p.mp4'))).toEqual([]);
  expect(done?.master.key.replace(/[^/]+$/, '')).toBe(left?.master.key.replace(/[^/]+$/, ''));
  expect(done?.file.variants.map((variant) => variant.type).sort()).toEqual([
    '360p',
    '720p',
    'hls_360p',
    'hls_720p',
    'hls_master',
    'poster',
  ]);
});

it('does not replace a working ladder until the new one is whole', async () => {
  const id = await video();
  const { objects, store } = bucket();
  const service = new VariantService(store);
  await service.generateVariants(id);
  const before = await findFileById(id);

  const failing = bucket((key) => {
    if (rungOf(key) === '720p') throw new Error('storage unavailable');
  });
  await expect(
    new VariantService(failing.store).generateVariants(id, { reencode: true }),
  ).rejects.toThrow('storage unavailable');

  expect((await findFileById(id))?.variants).toEqual(before?.variants);
  expect((await playable(id, objects))?.rungs).toEqual(['hls_360p.m3u8', 'hls_720p.m3u8']);
});

it('writes nothing more for a file that left the state it was encoded for', async () => {
  const id = await video();
  const { store } = bucket(async (key) => {
    // The owner makes it private while the second rung is being stored.
    if (rungOf(key) === '720p') await updateFile(id, { visibility: 'private' });
  });

  await expect(new VariantService(store).generateVariants(id)).rejects.toThrow(
    'File changed while its video was being encoded',
  );

  const file = await findFileById(id);
  expect(file?.variants.map((variant) => variant.type)).not.toContain('hls_720p');
});

it('keeps a poster its owner chose while the encode ran', async () => {
  const id = await video();
  const { store } = bucket(async (key) => {
    if (rungOf(key) === '720p') {
      await upsertVariant(id, {
        type: 'poster',
        key: 'public/chosen/poster.jpg',
        readyAt: new Date(),
        metadata: { fileOwned: true, profile: 'chosen' },
      });
    }
  });

  await new VariantService(store).generateVariants(id);

  const file = await findFileById(id);
  expect(file?.variants.filter((variant) => variant.type === 'poster').map((v) => v.key)).toEqual([
    'public/chosen/poster.jpg',
  ]);
});
