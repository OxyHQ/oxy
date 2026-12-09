/**
 * A video's caption tracks and custom poster, against a REAL Postgres.
 *
 * Both belong to ONE row, not to its bytes (`videoCaptions.ts`): they are
 * stored in a directory of the row's own, never copied to a twin, never
 * replaced by a twin's copy, and the image sizes a custom poster renders carry
 * the poster's ready time as their CDN revision. S3 is stubbed; Sharp runs for
 * real.
 */

import sharp from 'sharp';
import { randomBytes } from 'node:crypto';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { fileVariants, files, users } from '../../db/schema';
import { VariantService } from '../variantService';
import { findFileById } from '../fileRepository';
import { customPosterRevision } from '../videoCaptions';
import type { S3Service } from '../s3Service';
import type { FileRecord, FileVariantRecord } from '../../types/file.types';

interface Upload {
  key: string;
  buffer: Buffer;
  options?: { contentType?: string };
}

function fakeS3(download: () => Promise<Buffer> = () => Promise.resolve(Buffer.alloc(0))) {
  const uploads: Upload[] = [];
  const deleted: string[] = [];
  const s3 = {
    uploadBuffer: jest.fn((key: string, buffer: Buffer, options?: { contentType?: string }) => {
      uploads.push({ key, buffer, options });
      return Promise.resolve();
    }),
    downloadBuffer: jest.fn(download),
    deleteFile: jest.fn((key: string) => {
      deleted.push(key);
      return Promise.resolve();
    }),
    fileExists: jest.fn(() => Promise.resolve(true)),
  } as unknown as S3Service;
  return { s3, uploads, deleted };
}

const sha = () => randomBytes(32).toString('hex');
const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.500\nHola\n';

async function insertFile(
  sha256: string,
  mime: string,
  variants: Array<Partial<FileVariantRecord> & { type: string; key: string }> = [],
): Promise<FileRecord> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256,
      size: 2048,
      mime,
      ext: mime.split('/')[1] ?? '',
      visibility: 'public',
      storageKey: `public/content/2026/09/${sha256.slice(0, 2)}/${sha256}`,
      ownerUserId: owner.id,
    })
    .returning({ id: files.id });
  for (const variant of variants) {
    await getDb()
      .insert(fileVariants)
      .values({ readyAt: new Date(), ...variant, fileId: row.id });
  }
  const file = await findFileById(row.id);
  if (!file) throw new Error('fixture row missing');
  return file;
}

async function reload(file: FileRecord): Promise<FileRecord> {
  const fresh = await findFileById(file.id);
  if (!fresh) throw new Error('row missing');
  return fresh;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('caption tracks', () => {
  it("stores a track in a directory of the row's own and replaces the language's previous one", async () => {
    const sha256 = sha();
    const video = await insertFile(sha256, 'video/mp4');
    const { s3, uploads, deleted } = fakeS3();
    const service = new VariantService(s3);

    await service.setCaption(video, { lang: 'es', label: 'Castellano', vtt: VTT, auto: false });

    expect(uploads).toHaveLength(1);
    expect(uploads[0].key).toMatch(
      new RegExp(
        `^public/variants/\\d{4}/\\d{2}/${sha256.slice(0, 2)}/${sha256}/captions/[0-9a-f-]{36}/captions_es\\.vtt`,
      ),
    );
    expect(uploads[0].options?.contentType).toBe('text/vtt; charset=utf-8');
    expect(uploads[0].buffer.toString('utf8')).toBe(VTT);
    const stored = (await reload(video)).variants.filter((v) => v.type === 'captions_es');
    expect(stored).toHaveLength(1);
    expect(stored[0].metadata).toMatchObject({ auto: false, label: 'Castellano', fileOwned: true });

    const first = stored[0].key;
    const fresh = await reload(video);
    await service.setCaption(fresh, { lang: 'es', vtt: VTT, auto: false });

    const after = (await reload(video)).variants.filter((v) => v.type === 'captions_es');
    expect(after).toHaveLength(1);
    expect(after[0].key).not.toBe(first);
    expect(deleted).toEqual([first]);
  });

  it('removes a track with its object', async () => {
    const video = await insertFile(sha(), 'video/mp4');
    const { s3, deleted } = fakeS3();
    const service = new VariantService(s3);
    await service.setCaption(video, { lang: 'en', vtt: VTT, auto: true });
    const key = (await reload(video)).variants.find((v) => v.type === 'captions_en')?.key;

    expect(await service.deleteCaption(await reload(video), 'en')).toBe(true);
    expect(await service.deleteCaption(await reload(video), 'en')).toBe(false);

    expect((await reload(video)).variants.some((v) => v.type === 'captions_en')).toBe(false);
    expect(deleted).toEqual([key]);
  });

  it('is a no-op for automatic captions while no transcriber is configured', async () => {
    const video = await insertFile(sha(), 'video/mp4');
    const { s3, uploads } = fakeS3();

    await new VariantService(s3).generateAutoCaptions(video, '/nonexistent/original', 12);

    expect(uploads).toHaveLength(0);
  });
});

describe('a twin', () => {
  it("never receives another row's captions or custom poster, and keeps its own poster", async () => {
    const sha256 = sha();
    const dir = `public/variants/2026/09/${sha256.slice(0, 2)}/${sha256}/`;
    // No renderer for this mime: only the twin copy runs.
    await insertFile(sha256, 'application/octet-stream', [
      { type: 'thumb', key: `${dir}thumb.webp` },
      {
        type: 'captions_es',
        key: `${dir}captions/a/captions_es.vtt`,
        metadata: { fileOwned: true, auto: false },
      },
      { type: 'poster', key: `${dir}poster/a/poster.jpg`, metadata: { fileOwned: true } },
    ]);
    const mine = await insertFile(sha256, 'application/octet-stream', [
      { type: 'poster', key: `${dir}poster/b/poster.jpg`, metadata: { fileOwned: true } },
    ]);

    await new VariantService(fakeS3().s3).generateVariants(mine.id);

    const keys = (await reload(mine)).variants.map((v) => v.key).sort();
    expect(keys).toEqual([`${dir}poster/b/poster.jpg`, `${dir}thumb.webp`].sort());
  });
});

describe('a custom poster', () => {
  async function png(): Promise<Buffer> {
    return sharp({
      create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 30, b: 30 } },
    })
      .png()
      .toBuffer();
  }

  it('from an image: the old sizes go, and each size renders again from it at its revision', async () => {
    const sha256 = sha();
    const dir = `public/variants/2026/09/${sha256.slice(0, 2)}/${sha256}/`;
    const video = await insertFile(sha256, 'video/mp4', [
      { type: 'poster', key: `${dir}poster.jpg`, metadata: { type: 'poster' } },
      { type: 'w1280', key: `${dir}w1280.webp`, metadata: { format: 'webp' } },
    ]);
    const image = await insertFile(sha(), 'image/png');
    const bytes = await png();
    const { s3, uploads, deleted } = fakeS3(() => Promise.resolve(bytes));
    const service = new VariantService(s3);

    const poster = await service.setPosterFromImage(video, image);

    expect(poster.key).toMatch(new RegExp(`/${sha256}/poster/[0-9a-f-]{36}/poster\\.jpg$`));
    expect(poster.metadata).toMatchObject({ source: 'image', fileOwned: true });
    expect(uploads.map((u) => u.key)).toEqual([poster.key]);
    // The automatic poster and size are shared content keys: never deleted.
    expect(deleted).toEqual([]);
    let fresh = await reload(video);
    expect(fresh.variants.some((v) => v.type === 'w1280')).toBe(false);
    const revision = customPosterRevision(fresh);
    expect(revision).toBe(new Date(poster.readyAt as Date).toISOString());

    const size = await service.ensureVideoImageVariant(fresh, 'w1280');

    const profile = poster.metadata?.profile as string;
    expect(size.key).toContain(`/${sha256}/${profile}/w1280.webp`);
    expect(size.metadata).toMatchObject({ fileOwned: true, profile });
    expect(new Date(size.readyAt as Date).toISOString()).toBe(revision);
    fresh = await reload(video);
    expect(customPosterRevision(fresh)).toBe(revision);
  });

  it('refuses a file that is not an image', async () => {
    const video = await insertFile(sha(), 'video/mp4');
    const other = await insertFile(sha(), 'video/mp4');

    await expect(new VariantService(fakeS3().s3).setPosterFromImage(video, other)).rejects.toThrow(
      'The poster must be an image',
    );
  });

  it('reset drops the custom poster and its sizes with their objects', async () => {
    const sha256 = sha();
    const dir = `public/variants/2026/09/${sha256.slice(0, 2)}/${sha256}/`;
    const video = await insertFile(sha256, 'video/mp4', [
      {
        type: 'poster',
        key: `${dir}poster/c/poster.jpg`,
        metadata: { fileOwned: true, profile: 'poster/c' },
      },
      {
        type: 'w320',
        key: `${dir}poster/c/w320.webp`,
        metadata: { fileOwned: true, profile: 'poster/c' },
      },
      {
        type: 'captions_fr',
        key: `${dir}captions/d/captions_fr.vtt`,
        metadata: { fileOwned: true },
      },
    ]);
    const { s3, deleted } = fakeS3();
    const service = new VariantService(s3);
    const regenerated = jest
      .spyOn(service, 'ensureVideoPoster')
      .mockResolvedValue({} as FileVariantRecord);

    await service.resetPoster(video);

    expect(regenerated).toHaveBeenCalledTimes(1);
    expect(deleted.sort()).toEqual([`${dir}poster/c/poster.jpg`, `${dir}poster/c/w320.webp`]);
    const types = (await reload(video)).variants.map((v) => v.type);
    expect(types).toEqual(['captions_fr']);
  });
});
