/**
 * An image that arrives in a flood (federated media, an application's import)
 * gets no renditions ahead of time: its dimensions are recorded and every size
 * renders on its first read — against a REAL Postgres and real Sharp, with
 * storage faked.
 */

import { randomBytes } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import sharp from 'sharp';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { fileVariants, files, users } from '../../db/schema';
import { resolveFileMediaMetadata } from '../../utils/fileMediaMetadata';
import type { S3Service } from '../s3Service';
import { VariantService } from '../variantService';

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});

async function image(metadata: Record<string, unknown>): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const sha256 = randomBytes(32).toString('hex');
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256,
      size: 1_000,
      mime: 'image/png',
      ext: 'png',
      visibility: 'public',
      status: 'active',
      storageKey: `public/content/2026/12/${sha256.slice(0, 2)}/${sha256}.png`,
      ownerUserId: owner.id,
      metadata,
    })
    .returning({ id: files.id });
  return row.id;
}

async function storage() {
  const bytes = await sharp({
    create: { width: 640, height: 480, channels: 3, background: '#336699' },
  })
    .png()
    .toBuffer();
  return {
    downloadBuffer: jest.fn(() => Promise.resolve(bytes)),
    uploadBuffer: jest.fn(() => Promise.resolve()),
    fileExists: jest.fn(() => Promise.resolve(true)),
  };
}

const variantsOf = (id: string) =>
  getDb().select().from(fileVariants).where(eq(fileVariants.fileId, id));

it.each([
  ['federated media', { source: 'federation', serviceAppId: 'app' }],
  ['an imported image', { source: 'import', serviceAppId: 'app' }],
])('records the dimensions of %s and renders nothing', async (_name, metadata) => {
  const s3 = await storage();
  const id = await image(metadata);

  await new VariantService(s3 as unknown as S3Service).generateVariants(id);

  const [file] = await getDb().select().from(files).where(eq(files.id, id));
  expect(resolveFileMediaMetadata({ ...file, variants: [] })).toMatchObject({
    width: 640,
    height: 480,
  });
  expect(file.metadata).toMatchObject(metadata);
  expect(s3.uploadBuffer).not.toHaveBeenCalled();
  expect(await variantsOf(id)).toEqual([]);
});

it('records the original size even when a smaller one was already rendered', async () => {
  const s3 = await storage();
  const id = await image({ source: 'federation' });
  await getDb()
    .insert(fileVariants)
    .values({ fileId: id, type: 'w320', key: 'k', width: 320, height: 240, size: 1 });

  await new VariantService(s3 as unknown as S3Service).generateVariants(id);

  const [file] = await getDb().select().from(files).where(eq(files.id, id));
  expect(file.metadata).toMatchObject({ media: { width: 640, height: 480 } });
});

it('does not read the object again when the dimensions are already recorded', async () => {
  const s3 = await storage();
  const id = await image({ source: 'federation', media: { width: 4, height: 3 } });

  await new VariantService(s3 as unknown as S3Service).generateVariants(id);

  expect(s3.downloadBuffer).not.toHaveBeenCalled();
});
