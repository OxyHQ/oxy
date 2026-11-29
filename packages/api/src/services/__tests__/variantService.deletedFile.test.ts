/**
 * A deleted or lost file's rendition request completes without work, against a
 * REAL Postgres: there is no original left to read, so `generateVariants`
 * returns before downloading anything instead of failing three times on
 * NoSuchKey (2026-11-29: all 30 such failures in a day were deleted federated
 * media with no references). An active file still renders.
 */

import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { files, users } from '../../db/schema';
import type { S3Service } from '../s3Service';
import { VariantService } from '../variantService';

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

async function imageFile(status: 'active' | 'deleted' | 'lost'): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256: randomBytes(32).toString('hex'),
      size: 1024,
      mime: 'image/png',
      ext: 'png',
      visibility: 'public',
      status,
      storageKey: 'public/uploads/2026/11/aa/original.png',
      ownerUserId: owner.id,
    })
    .returning({ id: files.id });
  return row.id;
}

function bucket(original: Buffer) {
  return {
    downloadBuffer: jest.fn(() => Promise.resolve(original)),
    uploadBuffer: jest.fn(() => Promise.resolve()),
    copyFile: jest.fn(() => Promise.resolve()),
    fileExists: jest.fn(() => Promise.resolve(false)),
    deleteFile: jest.fn(() => Promise.resolve()),
  };
}

describe('generateVariants and file status', () => {
  const png = () =>
    sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .png()
      .toBuffer();

  it.each(['deleted', 'lost'] as const)('a %s file reads and writes nothing', async (status) => {
    const s3 = bucket(await png());
    await new VariantService(s3 as unknown as S3Service).generateVariants(await imageFile(status));
    expect(s3.downloadBuffer).not.toHaveBeenCalled();
    expect(s3.uploadBuffer).not.toHaveBeenCalled();
  });

  it('an active file still renders', async () => {
    const s3 = bucket(await png());
    await new VariantService(s3 as unknown as S3Service).generateVariants(
      await imageFile('active'),
    );
    expect(s3.downloadBuffer).toHaveBeenCalled();
    expect(s3.uploadBuffer).toHaveBeenCalled();
  });
});
