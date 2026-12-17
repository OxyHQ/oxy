/**
 * A federated video gets no ladder (`skipsVideoLadder`), but its header is
 * still probed, so `/assets/service/by-ids` can say what it is (duration, size,
 * whether it has an audio track) — against a REAL Postgres, with ffprobe
 * stubbed and no byte uploaded.
 */

import { randomBytes } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { files, users } from '../../db/schema';
import { resolveFileHasAudio, resolveFileMediaMetadata } from '../../utils/fileMediaMetadata';
import type { S3Service } from '../s3Service';
import { VariantService } from '../variantService';

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

async function federatedVideo(): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const [row] = await getDb()
    .insert(files)
    .values({
      sha256: randomBytes(32).toString('hex'),
      size: 90_000,
      mime: 'video/mp4',
      ext: 'mp4',
      visibility: 'public',
      status: 'active',
      storageKey: 'public/uploads/2026/12/aa/original.mp4',
      ownerUserId: owner.id,
      metadata: { source: 'federation', serviceAppId: 'app' },
    })
    .returning({ id: files.id });
  return row.id;
}

describe('a federated video served as stored', () => {
  it('is probed, not encoded, and says it has no audio track', async () => {
    const s3 = {
      getPresignedDownloadUrl: jest.fn(() => Promise.resolve('https://bucket.test/original.mp4')),
      uploadBuffer: jest.fn(() => Promise.resolve()),
      downloadFile: jest.fn(() => Promise.resolve()),
    };
    const service = new VariantService(s3 as unknown as S3Service);
    const probe = jest
      .spyOn(
        service as unknown as { probeVideoMetadata: () => Promise<unknown> },
        'probeVideoMetadata',
      )
      .mockResolvedValue({
        duration: 4.2,
        width: 480,
        height: 480,
        bitrate: 170_000,
        codec: 'h264',
      });
    const id = await federatedVideo();

    await service.generateVariants(id);

    expect(probe).toHaveBeenCalledWith('https://bucket.test/original.mp4');
    expect(s3.uploadBuffer).not.toHaveBeenCalled();
    expect(s3.downloadFile).not.toHaveBeenCalled();
    const [file] = await getDb().select().from(files).where(eq(files.id, id));
    expect(file.metadata).toMatchObject({
      source: 'federation',
      video: { codec: 'h264', duration: 4.2, width: 480, height: 480 },
    });
    expect(resolveFileHasAudio(file)).toBe(false);
    expect(resolveFileMediaMetadata(file).durationSec).toBe(4.2);
  });

  it('records a file with no video stream, so no later pass probes it again', async () => {
    const s3 = {
      getPresignedDownloadUrl: jest.fn(() => Promise.resolve('https://bucket.test/a.mp4')),
    };
    const service = new VariantService(s3 as unknown as S3Service);
    jest
      .spyOn(
        service as unknown as { probeVideoMetadata: () => Promise<unknown> },
        'probeVideoMetadata',
      )
      .mockRejectedValue(new Error('Source contains no video stream'));
    const id = await federatedVideo();

    await expect(service.extractSourceMetadataOnly(id)).resolves.toBe(false);
    const [file] = await getDb().select().from(files).where(eq(files.id, id));
    expect(file.metadata).toMatchObject({ video: { noVideoStream: true } });
  });

  it('stays served as stored when the probe fails', async () => {
    const s3 = {
      getPresignedDownloadUrl: jest.fn(() => Promise.resolve('https://bucket.test/x.mp4')),
    };
    const service = new VariantService(s3 as unknown as S3Service);
    jest
      .spyOn(
        service as unknown as { probeVideoMetadata: () => Promise<unknown> },
        'probeVideoMetadata',
      )
      .mockRejectedValue(new Error('ffprobe timed out'));
    const id = await federatedVideo();

    await expect(service.generateVariants(id)).resolves.toBeUndefined();
    const [file] = await getDb().select().from(files).where(eq(files.id, id));
    expect(file.metadata).toEqual({ source: 'federation', serviceAppId: 'app' });
  });
});
