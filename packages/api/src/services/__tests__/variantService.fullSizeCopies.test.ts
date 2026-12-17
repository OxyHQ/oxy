/**
 * Full-size image renditions are copied, not re-rendered and re-uploaded.
 *
 * Every rung of the image ladder whose box holds the whole (EXIF-oriented)
 * image renders the image at its own size (`withoutEnlargement`), so those
 * rungs are byte-identical. A 400x300 federated image used to upload the same
 * bytes three times (w640, w1280, w2048) from AWS to the bucket; the first is
 * still rendered and uploaded, the rest are server-side copies of it.
 *
 * What a client is served must not change, so each case checks, against a REAL
 * Postgres and real Sharp:
 *  - the rows' keys (the URLs `GET /cdn/:id?variant=` redirects to) are the
 *    same names as before, one per rung;
 *  - the bytes stored under each key are exactly what the previous code
 *    rendered for that rung (computed here with the previous pipeline);
 *  - which rungs were uploaded and which were copied.
 */

import sharp from 'sharp';
import { randomBytes, randomFillSync } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { fileVariants, files, users } from '../../db/schema';
import { VariantService, orientedSize, rungHoldsImage } from '../variantService';
import type { S3Service } from '../s3Service';

const LADDER: Array<{ type: string; width: number; height?: number }> = [
  { type: 'w96', width: 96, height: 96 },
  { type: 'w128', width: 128, height: 128 },
  { type: 'thumb', width: 256, height: 256 },
  { type: 'w320', width: 320 },
  { type: 'w640', width: 640 },
  { type: 'w1280', width: 1280 },
  { type: 'w2048', width: 2048 },
];

interface FakeBucket {
  s3: S3Service;
  objects: Map<string, { bytes: Buffer; contentType?: string; cacheControl?: string }>;
  uploaded: string[];
  copied: Array<{ from: string; to: string }>;
}

function fakeBucket(original: Buffer, opts: { copyFails?: boolean } = {}): FakeBucket {
  const objects: FakeBucket['objects'] = new Map();
  const uploaded: string[] = [];
  const copied: FakeBucket['copied'] = [];
  const s3 = {
    downloadBuffer: jest.fn(() => Promise.resolve(original)),
    fileExists: jest.fn(() => Promise.resolve(false)),
    deleteFile: jest.fn((key: string) => {
      objects.delete(key);
      return Promise.resolve();
    }),
    uploadBuffer: jest.fn(
      (key: string, bytes: Buffer, o: { contentType?: string; cacheControl?: string } = {}) => {
        uploaded.push(key);
        objects.set(key, { bytes, contentType: o.contentType, cacheControl: o.cacheControl });
        return Promise.resolve();
      },
    ),
    copyFile: jest.fn((from: string, to: string) => {
      if (opts.copyFails) return Promise.reject(new Error('copy refused'));
      const source = objects.get(from);
      if (!source) return Promise.reject(new Error(`no such key ${from}`));
      copied.push({ from, to });
      // CopyObject keeps the source's metadata (MetadataDirective COPY).
      objects.set(to, { ...source });
      return Promise.resolve();
    }),
  } as unknown as S3Service;
  return { s3, objects, uploaded, copied };
}

async function insertImage(mime = 'image/jpeg'): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const [row] = await getDb()
    .insert(files)
    .values({
      // Random per case: rows for one hash share renditions across the table.
      sha256: randomBytes(32).toString('hex'),
      size: 4096,
      mime,
      ext: 'jpg',
      visibility: 'public',
      storageKey: 'public/uploads/2026/11/aa/original.jpg',
      ownerUserId: owner.id,
    })
    .returning();
  return row.id;
}

async function noiseJpeg(width: number, height: number, orientation?: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  randomFillSync(pixels);
  const image = sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 });
  return (orientation ? image.withMetadata({ orientation }) : image).toBuffer();
}

/** The rung exactly as the code before this change rendered it. */
function previousRender(original: Buffer, rung: { width: number; height?: number }) {
  return sharp(original, { failOn: 'none', limitInputPixels: 64_000_000 })
    .rotate()
    .resize({ width: rung.width, height: rung.height, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();
}

async function generate(original: Buffer, bucketOpts?: { copyFails?: boolean }) {
  const bucket = fakeBucket(original, bucketOpts);
  const fileId = await insertImage();
  await new VariantService(bucket.s3).generateVariants(fileId);
  const rows = await getDb().select().from(fileVariants).where(eq(fileVariants.fileId, fileId));
  const byType = new Map(rows.map((row) => [row.type, row]));
  return { bucket, byType };
}

function keyOf(byType: Map<string, { key: string }>, type: string): string {
  const row = byType.get(type);
  if (!row) throw new Error(`no ${type} row`);
  return row.key;
}

/** Each rung's row points at a key holding exactly the previous code's bytes. */
async function expectServedAsBefore(
  original: Buffer,
  { bucket, byType }: Awaited<ReturnType<typeof generate>>,
) {
  for (const rung of LADDER) {
    const row = byType.get(rung.type);
    if (!row) throw new Error(`no ${rung.type} row`);
    expect(row.key).toMatch(new RegExp(`/${rung.type}\\.webp$`));
    const stored = bucket.objects.get(row.key);
    if (!stored) throw new Error(`nothing stored under ${row.key}`);
    expect(stored.bytes.equals(await previousRender(original, rung))).toBe(true);
    expect(stored.contentType).toBe('image/webp');
    expect(stored.cacheControl).toMatch(/immutable/);
    expect(row.size).toBe(stored.bytes.length);
    // The row's recorded box is unchanged: the rung's nominal width.
    expect(row.width).toBe(rung.width);
  }
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('orientedSize / rungHoldsImage', () => {
  it('swaps width and height for EXIF orientations 5-8 only', () => {
    expect(orientedSize({ width: 400, height: 300 })).toEqual({ width: 400, height: 300 });
    expect(orientedSize({ width: 400, height: 300, orientation: 3 })).toEqual({
      width: 400,
      height: 300,
    });
    expect(orientedSize({ width: 400, height: 300, orientation: 6 })).toEqual({
      width: 300,
      height: 400,
    });
    expect(orientedSize({ width: 0, height: 300 })).toBeUndefined();
  });

  it('a box holds the image only when it fits on every bound side', () => {
    expect(rungHoldsImage({ width: 640 }, { width: 400, height: 3000 })).toBe(true);
    expect(rungHoldsImage({ width: 400 }, { width: 400, height: 300 })).toBe(true);
    expect(rungHoldsImage({ width: 320 }, { width: 400, height: 300 })).toBe(false);
    expect(rungHoldsImage({ width: 256, height: 256 }, { width: 200, height: 400 })).toBe(false);
    expect(rungHoldsImage({ width: 256, height: 256 }, { width: 200, height: 200 })).toBe(true);
    expect(rungHoldsImage({ width: 2048 }, undefined)).toBe(false);
  });
});

describe('generateVariants: full-size rungs are copies of one rendition', () => {
  it('400x300: renders up to w640 and copies w1280 and w2048 from it, served as before', async () => {
    const original = await noiseJpeg(400, 300);
    const result = await generate(original);
    await expectServedAsBefore(original, result);

    const { bucket, byType } = result;
    expect(bucket.uploaded.map((k) => k.split('/').pop())).toEqual([
      'w96.webp',
      'w128.webp',
      'thumb.webp',
      'w320.webp',
      'w640.webp',
    ]);
    const w640 = keyOf(byType, 'w640');
    expect(bucket.copied).toEqual([
      { from: w640, to: keyOf(byType, 'w1280') },
      { from: w640, to: keyOf(byType, 'w2048') },
    ]);
  });

  it('EXIF orientation 6 (stored 400x300, shown 300x400): w320 already holds it', async () => {
    const original = await noiseJpeg(400, 300, 6);
    const result = await generate(original);
    await expectServedAsBefore(original, result);

    const w320 = keyOf(result.byType, 'w320');
    expect(result.bucket.uploaded).toHaveLength(4);
    expect(result.bucket.copied.map((c) => c.from)).toEqual([w320, w320, w320]);
  });

  it('an 80x80 avatar: one rendition (w96) and six copies', async () => {
    const original = await noiseJpeg(80, 80);
    const result = await generate(original);
    await expectServedAsBefore(original, result);

    expect(result.bucket.uploaded.map((k) => k.split('/').pop())).toEqual(['w96.webp']);
    expect(result.bucket.copied).toHaveLength(6);
  });

  it('an image larger than every rung: every rung rendered, nothing copied', async () => {
    const original = await noiseJpeg(2400, 1600);
    const result = await generate(original);
    await expectServedAsBefore(original, result);

    expect(result.bucket.uploaded).toHaveLength(7);
    expect(result.bucket.copied).toHaveLength(0);
  });

  it('a refused copy uploads the same bytes instead: still served as before', async () => {
    const original = await noiseJpeg(400, 300);
    const result = await generate(original, { copyFails: true });
    await expectServedAsBefore(original, result);

    expect(result.bucket.uploaded).toHaveLength(7);
    expect(result.bucket.copied).toHaveLength(0);
  });
});
