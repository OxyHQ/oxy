/**
 * The federation media cache's declared holders are real first-party
 * applications from the registry, so the retention pass asks the application
 * that actually caches (`services/federationCacheHolders.service.ts`).
 */
import { FEDERATION_MEDIA_CACHE_HOLDER_APPLICATION_IDS } from '../federationCache';
import { MENTION_APPLICATION_ID } from '../../scripts/seedOxyApplicationsSpecs';

describe('FEDERATION_MEDIA_CACHE_HOLDER_APPLICATION_IDS', () => {
  it('is exactly Mention, the one application that caches federated media', () => {
    expect(FEDERATION_MEDIA_CACHE_HOLDER_APPLICATION_IDS).toEqual([MENTION_APPLICATION_ID]);
  });
});
