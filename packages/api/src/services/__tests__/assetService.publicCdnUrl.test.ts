/**
 * AssetService.getPublicCdnUrl — a public, active file's size is always
 * CDN-reachable.
 *
 * Production (2026-12-11): `cloud.oxy.so/<id>?variant=w1280` answered 404 for an
 * image whose original redirected fine. Its renditions existed (the origin
 * stream served them) but at their bare, private spelling with no `public/`
 * copy, so the probe returned null and the public resolver 404'd every size of
 * an image that exists. A public file whose object sits at a bare key is now
 * published (copied under `public/`, row repointed) on the spot.
 */

import { AssetService } from '../assetService';
import type { S3Service } from '../s3Service';
import type { FileRecord, FileVariantRecord } from '../../types/file.types';

jest.mock('../variantService', () => ({
  VariantService: class {
    constructor(_s3: unknown) {
      /* the ready rendition is in the row; nothing renders here */
    }
  },
}));

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const BARE_W1280 = 'variants/2026/07/f4/f443/w1280.webp';

function imageFile(variantKey: string): FileRecord {
  const variant: FileVariantRecord = {
    id: 'variant-w1280',
    fileId: 'file-image-1',
    type: 'w1280',
    key: variantKey,
    width: 1280,
    height: 960,
    readyAt: new Date('2026-07-01T00:00:00.000Z'),
    size: 135_586,
    metadata: { format: 'webp' },
  };
  return {
    id: 'file-image-1',
    sha256: 'f4'.repeat(32),
    size: 532_982,
    mime: 'image/jpeg',
    ext: 'jpg',
    visibility: 'public',
    storageKey: 'public/content/2026/07/f4/f443.jpg',
    status: 'active',
    ownerUserId: 'user-1',
    variants: [variant],
    accessGrants: [],
  };
}

function build(objects: Set<string>) {
  const s3 = {
    fileExists: jest.fn((key: string) => Promise.resolve(objects.has(key))),
  } as unknown as S3Service;
  const service = new AssetService(s3);
  const enterServing = jest
    .spyOn(service, 'enterServing')
    .mockImplementation(async (file: FileRecord) => {
      for (const variant of file.variants) {
        if (objects.has(variant.key)) objects.add(`public/${variant.key}`);
      }
      return file;
    });
  return { service, enterServing };
}

describe('AssetService.getPublicCdnUrl — sizes of a public image', () => {
  it('publishes a rendition stranded at its private spelling instead of answering null', async () => {
    const objects = new Set(['public/content/2026/07/f4/f443.jpg', BARE_W1280]);
    const { service, enterServing } = build(objects);
    const file = imageFile(BARE_W1280);

    const url = await service.getPublicCdnUrl(file, 'w1280');

    expect(enterServing).toHaveBeenCalledTimes(1);
    expect(url).toBe(`https://cloud.oxy.so/${BARE_W1280}`);
  });

  it('serves a rendition already under public/ without relocating anything', async () => {
    const objects = new Set(['public/content/2026/07/f4/f443.jpg', `public/${BARE_W1280}`]);
    const { service, enterServing } = build(objects);

    const url = await service.getPublicCdnUrl(imageFile(`public/${BARE_W1280}`), 'w1280');

    expect(url).toBe(`https://cloud.oxy.so/${BARE_W1280}`);
    expect(enterServing).not.toHaveBeenCalled();
  });

  it('never publishes a private file', async () => {
    const objects = new Set([BARE_W1280]);
    const { service, enterServing } = build(objects);

    const url = await service.getPublicCdnUrl(
      { ...imageFile(BARE_W1280), visibility: 'private' },
      'w1280',
    );

    expect(url).toBeNull();
    expect(enterServing).not.toHaveBeenCalled();
  });
});
