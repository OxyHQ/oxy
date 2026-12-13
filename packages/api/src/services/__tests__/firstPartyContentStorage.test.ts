/**
 * The first-party content tier: an Oxy application's own content account (its
 * registry entry's `contentAccountIds`) stores against the tier, not a person's
 * free allowance; no other account, and no third party's declaration, gets it.
 */
import {
  FIRST_PARTY_CONTENT_STORAGE_BYTES,
  firstPartyContentStorageBytes,
} from '../storageQuota.service';
import { MENTION_APPLICATION_ID, SEED_APPS } from '../../scripts/seedOxyApplicationsSpecs';

it("gives an Oxy application's declared content account the first-party tier, and nobody else", () => {
  const apps = [
    { type: 'first_party' as const, contentAccountIds: ['content-account'] },
    { type: 'third_party' as const, contentAccountIds: ['third-party-account'] },
  ];
  expect(firstPartyContentStorageBytes('content-account', apps)).toBe(
    FIRST_PARTY_CONTENT_STORAGE_BYTES,
  );
  expect(firstPartyContentStorageBytes('third-party-account', apps)).toBe(0);
  expect(firstPartyContentStorageBytes('a-person', apps)).toBe(0);
});

it("declares @mention, Mention Watch's catalog account, as Mention's content account", () => {
  const mention = SEED_APPS.find((app) => app.id === MENTION_APPLICATION_ID);
  expect(mention?.type).toBe('first_party');
  expect(mention?.contentAccountIds).toEqual(['6a4341961ad60df36c187337']);
  expect(firstPartyContentStorageBytes('6a4341961ad60df36c187337')).toBe(
    FIRST_PARTY_CONTENT_STORAGE_BYTES,
  );
});
