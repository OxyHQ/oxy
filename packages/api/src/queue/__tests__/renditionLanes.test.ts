/**
 * Which lane a file's rendition request belongs in, whether it gets renditions
 * ahead of time, and whether it needs an encoder.
 */

import { FEDERATION_MEDIA_CACHE_PURPOSE } from '../../constants/federationCache';
import { renditionNeedsEncoder, skipsEagerImageRenditions } from '../../services/renditionPlan';
import { renditionLaneFor } from '../../services/renditionRequests';
import { VIDEO_RENDITION_PROFILE } from '../../services/video-renditions';

const image = { mime: 'image/jpeg', purpose: 'user' as const };
const video = {
  mime: 'video/webm',
  purpose: 'user' as const,
  status: 'active' as const,
  systemOwner: null,
  variants: [],
};

describe('renditionLaneFor', () => {
  it('sends the floods to bulk: other servers media, and imported images', () => {
    expect(
      renditionLaneFor({ ...image, purpose: FEDERATION_MEDIA_CACHE_PURPOSE, metadata: {} }),
    ).toBe('bulk');
    expect(renditionLaneFor({ ...image, metadata: { source: 'federation' } })).toBe('bulk');
    expect(renditionLaneFor({ ...video, metadata: { source: 'federation' } })).toBe('bulk');
    expect(
      renditionLaneFor({ ...image, metadata: { source: 'import', serviceAppId: 'app' } }),
    ).toBe('bulk');
  });

  it('keeps fresh what a person uploads, and a film an application imports', () => {
    expect(renditionLaneFor({ ...image, metadata: undefined })).toBe('fresh');
    expect(renditionLaneFor({ ...image, metadata: { serviceAppId: 'app' } })).toBe('fresh');
    expect(renditionLaneFor({ ...video, metadata: { source: 'import' } })).toBe('fresh');
  });
});

describe('skipsEagerImageRenditions', () => {
  it('is only the images that arrive in floods', () => {
    expect(skipsEagerImageRenditions({ ...image, metadata: { source: 'federation' } })).toBe(true);
    expect(skipsEagerImageRenditions({ ...image, metadata: { source: 'import' } })).toBe(true);
    expect(
      skipsEagerImageRenditions({
        ...image,
        purpose: FEDERATION_MEDIA_CACHE_PURPOSE,
        metadata: {},
      }),
    ).toBe(true);
    expect(skipsEagerImageRenditions({ ...image, metadata: {} })).toBe(false);
    expect(skipsEagerImageRenditions({ ...video, metadata: { source: 'federation' } })).toBe(false);
  });
});

describe('renditionNeedsEncoder', () => {
  it('is a video that gets a ladder, or audio', () => {
    expect(renditionNeedsEncoder({ ...video, metadata: {} })).toBe(true);
    expect(renditionNeedsEncoder({ ...video, metadata: { source: 'import' } })).toBe(true);
    expect(renditionNeedsEncoder({ ...video, mime: 'audio/mpeg', metadata: {} })).toBe(true);
  });

  it('is not a federated video, a finished ladder, a deleted file or a picture', () => {
    expect(
      renditionNeedsEncoder({ ...video, mime: 'video/mp4', metadata: { source: 'federation' } }),
    ).toBe(false);
    expect(
      renditionNeedsEncoder({
        ...video,
        metadata: {},
        variants: [
          {
            id: 'v',
            fileId: 'f',
            type: 'hls_master',
            key: 'k',
            width: null,
            height: null,
            size: null,
            readyAt: new Date(),
            metadata: { encodingProfile: VIDEO_RENDITION_PROFILE },
          },
        ],
      }),
    ).toBe(false);
    expect(renditionNeedsEncoder({ ...video, status: 'deleted', metadata: {} })).toBe(false);
    expect(renditionNeedsEncoder({ ...video, mime: 'image/png', metadata: {} })).toBe(false);
  });
});
