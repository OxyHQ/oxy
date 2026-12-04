/**
 * THE INVARIANT of `scripts/seed-oxy-applications.ts`, pinned: the dry run
 * reports EXACTLY what the real run would change.
 *
 * Same class of bug as `registerCommonsClientsPlan.test.ts`: reconcile lived
 * inside `if (!dryRun)`, so dry runs under-reported updates.
 */

import {
  applySeedApplicationPlan,
  computeSeedApplicationPlan,
  decideSeedExactIdOwnership,
  readSeedApplicationState,
  seedExactIdRefusalMessage,
  type MutableSeedApplicationFields,
  type SeedApplicationState,
  type SeedApplicationTarget,
} from '../seedOxyApplicationsPlan';

const OWNER = '69b2d3df5d12f58c9800d651';

const COMMONS_TARGET: SeedApplicationTarget = {
  description:
    'Official Oxy Commons app — self-sovereign identity wallet and Sign-in-with-Oxy approvals (native).',
  type: 'first_party',
  ownerAccountId: OWNER,
  redirectUris: ['commons://', 'oxycommons://'],
  scopes: ['user:read'],
  capabilities: ['identity:approval'],
};

function commonsMissingCapability(): SeedApplicationState {
  return {
    description: COMMONS_TARGET.description,
    websiteUrl: null,
    webhookUrl: null,
    status: 'active',
    type: 'first_party',
    isOfficial: true,
    isInternal: false,
    ownerAccountId: OWNER,
    redirectUris: ['commons://', 'oxycommons://'],
    scopes: ['user:read'],
    capabilities: [],
  };
}

function mutableRecord(state: SeedApplicationState): MutableSeedApplicationFields {
  return { ...state };
}

describe('computeSeedApplicationPlan', () => {
  it('reports a capability union that a dry run would have hidden before the fix', () => {
    const plan = computeSeedApplicationPlan(commonsMissingCapability(), COMMONS_TARGET);

    expect(plan.creates).toBe(false);
    expect(plan.changes.map((change) => change.field)).toEqual(['capabilities']);
    expect(plan.changes[0]).toMatchObject({
      from: '(none)',
      to: 'identity:approval',
    });
  });

  it('treats null and undefined websiteUrl as equal', () => {
    const current = {
      ...commonsMissingCapability(),
      capabilities: ['identity:approval'],
    };
    const plan = computeSeedApplicationPlan(current, COMMONS_TARGET);

    expect(plan.changes.some((change) => change.field === 'websiteUrl')).toBe(false);
  });

  it('reports no changes when the record is already reconciled', () => {
    const current = {
      ...commonsMissingCapability(),
      capabilities: ['identity:approval'],
    };
    const plan = computeSeedApplicationPlan(current, COMMONS_TARGET);

    expect(plan.changes).toEqual([]);
  });

  it('applySeedApplicationPlan writes exactly the fields the plan reported', () => {
    const plan = computeSeedApplicationPlan(commonsMissingCapability(), COMMONS_TARGET);
    const record = mutableRecord(commonsMissingCapability());

    const written = applySeedApplicationPlan(record, plan);

    expect(written).toEqual(plan.changes.map((change) => change.field));
    expect(record.capabilities).toEqual(['identity:approval']);
  });

  it('readSeedApplicationState normalizes a null websiteUrl', () => {
    const state = readSeedApplicationState({
      description: 'x',
      websiteUrl: null,
      status: 'active',
      type: 'first_party',
      isOfficial: true,
      isInternal: false,
      ownerAccountId: OWNER,
      redirectUris: [],
      scopes: ['user:read'],
      capabilities: [],
    });

    expect(state.websiteUrl).toBeNull();
  });
});

describe('webhookUrl (account events, OxyHQ/Mention#1169)', () => {
  const HOOK = 'https://api.mention.earth/webhooks/oxy/account-events';

  it('sets a declared webhook and the dry run reports exactly that change', () => {
    const plan = computeSeedApplicationPlan(commonsMissingCapability(), {
      ...COMMONS_TARGET,
      capabilities: [],
      webhookUrl: HOOK,
    });
    expect(plan.changes).toEqual([{ field: 'webhookUrl', from: '(none)', to: HOOK }]);

    const record = mutableRecord(commonsMissingCapability());
    expect(applySeedApplicationPlan(record, plan)).toEqual(['webhookUrl']);
    expect(record.webhookUrl).toBe(HOOK);
  });

  it('leaves an undeclared webhook exactly as the Console set it', () => {
    const current = {
      ...commonsMissingCapability(),
      webhookUrl: 'https://console-set.example/hook',
    };
    const plan = computeSeedApplicationPlan(current, { ...COMMONS_TARGET, capabilities: [] });
    expect(plan.changes).toEqual([]);
    expect(plan.desired.webhookUrl).toBe('https://console-set.example/hook');
  });

  it('is a no-op once the declared webhook is in place', () => {
    const current = { ...commonsMissingCapability(), webhookUrl: HOOK };
    const plan = computeSeedApplicationPlan(current, {
      ...COMMONS_TARGET,
      capabilities: [],
      webhookUrl: HOOK,
    });
    expect(plan.changes).toEqual([]);
  });

  it('declares the webhook on a create', () => {
    const plan = computeSeedApplicationPlan(null, { ...COMMONS_TARGET, webhookUrl: HOOK });
    expect(plan.changes).toContainEqual({ field: 'webhookUrl', from: '(absent)', to: HOOK });
    expect(plan.desired.webhookUrl).toBe(HOOK);
  });

  it('reads a stored webhook back', () => {
    const state = readSeedApplicationState({
      description: 'x',
      webhookUrl: HOOK,
      status: 'active',
      type: 'first_party',
      isOfficial: true,
      isInternal: false,
      ownerAccountId: OWNER,
    });
    expect(state.webhookUrl).toBe(HOOK);
  });
});

describe('decideSeedExactIdOwnership', () => {
  const registrant = 'registrant';
  const decide = (createdByUserId: string | null, adoptUserId: string | null) =>
    decideSeedExactIdOwnership({ createdByUserId, platformOwnerId: OWNER, adoptUserId });

  it('keeps the platform owner’s own row, declared adopter or not', () => {
    expect(decide(OWNER, null)).toBe('own');
    // The run after an adoption: nothing left to adopt.
    expect(decide(OWNER, registrant)).toBe('own');
  });

  it('adopts only a row the declared account created', () => {
    expect(decide(registrant, registrant)).toBe('adopt');
    expect(decide('somebody-else', registrant)).toBe('refuse');
  });

  it('refuses another account’s row when no adopter is declared or none holds the username', () => {
    expect(decide(registrant, null)).toBe('refuse');
    // A deleted creator is not "the account that does not exist".
    expect(decide(null, null)).toBe('refuse');
    expect(decide(null, registrant)).toBe('refuse');
  });
});

describe('seedExactIdRefusalMessage', () => {
  const message = (declared: { username: string; userId: string | null } | null) =>
    seedExactIdRefusalMessage({
      applicationId: 'app-id',
      creator: { userId: 'creator-id', username: 'someone' },
      declared,
    });

  it('names the actual creator and the declared account', () => {
    expect(message({ username: 'nateus', userId: 'declared-id' })).toBe(
      'Exact application id app-id is already owned by another account; refusing to rebind it: ' +
        'creator creator-id (username someone); ' +
        'the spec declares adoption from "nateus" (declared-id)',
    );
  });

  it('says when no account holds the declared username, or none is declared', () => {
    expect(message({ username: 'nateus', userId: null })).toContain(
      '"nateus", which no account holds',
    );
    expect(message(null)).toContain('the spec declares no adoptFromCreatorUsername');
  });

  it('says when the creator is unknown', () => {
    expect(
      seedExactIdRefusalMessage({
        applicationId: 'app-id',
        creator: { userId: null, username: null },
        declared: null,
      }),
    ).toContain('no recorded creator');
  });
});
