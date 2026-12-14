import { SUPERVISED_ACTIONS } from '@oxy.so/contracts';
import { hasServiceAuthority, hasServiceCapability } from '../serviceAuthority';
import { consumerSupports } from '../../services/supervisionPolicy.service';
import type { LiveAgencyServicePrincipal } from '../../services/agencyServicePrincipal.service';

/**
 * ADR 0066 "Capabilities": Oxy's own services hold every scope and capability with no grant; a third party holds
 * exactly what it was granted. OxyHQ/Mention#2930: `safety:notification-delivery:v1` was never granted to Mention,
 * and every notification was written but none delivered live.
 */

const firstParty: LiveAgencyServicePrincipal = {
  applicationId: 'app-first',
  credentialId: 'wl_first',
  ownerAccountId: 'oxy',
  authority: 'first_party',
  capabilities: [],
};

function external(granted: {
  scopes?: string[];
  capabilities?: string[];
}): LiveAgencyServicePrincipal {
  return {
    applicationId: 'app-third',
    credentialId: 'cred-third',
    ownerAccountId: 'customer',
    authority: 'external',
    scopes: granted.scopes ?? [],
    capabilities: granted.capabilities ?? [],
  };
}

/** Every action a consumer may be asked to support (the supervised ones and the background lanes). */
const SAFETY_ACTIONS = [
  ...SUPERVISED_ACTIONS,
  'messaging-delivery',
  'notification-delivery',
  'content-publication',
] as const;

describe('hasServiceCapability', () => {
  it('gives an Oxy service every capability, with none stored', () => {
    for (const capability of [
      'safety:notification-delivery:v1',
      'catalog:mention',
      'agency:coordinate',
      'organizations:import:anything',
    ])
      expect(hasServiceCapability(firstParty, capability)).toBe(true);
  });

  it('gives a third party exactly what it was granted', () => {
    const granted = external({ capabilities: ['catalog:shop'] });
    expect(hasServiceCapability(granted, 'catalog:shop')).toBe(true);
    expect(hasServiceCapability(granted, 'catalog:mention')).toBe(false);
    expect(hasServiceCapability(external({}), 'safety:notification-delivery:v1')).toBe(false);
  });

  it('refuses no principal at all', () => {
    expect(hasServiceCapability(null, 'catalog:mention')).toBe(false);
    expect(hasServiceCapability(undefined, 'catalog:mention')).toBe(false);
    expect(hasServiceAuthority(null, 'safety:decide')).toBe(false);
  });
});

describe('consumerSupports (the safety gate)', () => {
  it('supports every safety action for an Oxy service with no grant (Mention#2930)', () => {
    for (const action of SAFETY_ACTIONS) expect(consumerSupports(firstParty, action)).toBe(true);
  });

  it('refuses a third party without the scope or the action, and supports it with both', () => {
    for (const action of SAFETY_ACTIONS) {
      expect(consumerSupports(external({}), action)).toBe(false);
      expect(consumerSupports(external({ scopes: ['safety:decide'] }), action)).toBe(false);
      expect(consumerSupports(external({ capabilities: [`safety:${action}:v1`] }), action)).toBe(
        false,
      );
      expect(
        consumerSupports(
          external({ scopes: ['safety:decide'], capabilities: [`safety:${action}:v1`] }),
          action,
        ),
      ).toBe(true);
    }
  });
});
