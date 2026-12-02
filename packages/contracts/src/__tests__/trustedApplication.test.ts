import { isTrustedApplication as fromClientEntry } from '../client';
import { isTrustedApplication as fromModule } from '../client/trustedApplication';
import { isTrustedApplication as fromRoot } from '../index';

const isTrustedApplication = fromModule;

/**
 * The three presentations that used to copy this rule. They now call
 * {@link isTrustedApplication}, so they agree exactly when the predicate does.
 */
function presentations(app: {
  isOfficial?: boolean;
  isInternal?: boolean;
  type?: string;
  status?: string;
}) {
  const trusted = isTrustedApplication(app);
  return {
    trusted,
    /** Auth `/authorize` and `/device`: trusted apps use the sign-in surface. */
    consentMode: trusted ? 'sign-in' : 'consent',
    /** Commons approval: external apps are the ones that list permissions. */
    showsExternalPermissions: !trusted,
    /** Console service credentials: trusted apps may present every scope. */
    presentsEveryScope: trusted,
  };
}

describe('isTrustedApplication', () => {
  it('is one function on the root entry and the client entry', () => {
    expect(fromRoot).toBe(fromModule);
    expect(fromClientEntry).toBe(fromModule);
  });

  it('trusts a first_party application from its type alone', () => {
    expect(isTrustedApplication({ type: 'first_party' })).toBe(true);
    expect(isTrustedApplication({ type: 'internal' })).toBe(true);
    expect(isTrustedApplication({ type: 'system' })).toBe(true);
  });

  it('does not trust a third_party application that is merely active', () => {
    const activeThirdParty = {
      type: 'third_party',
      status: 'active',
      isOfficial: false,
      isInternal: false,
    };
    expect(isTrustedApplication(activeThirdParty)).toBe(false);
  });

  it('trusts staff official and internal flags even on a third_party type', () => {
    expect(isTrustedApplication({ type: 'third_party', isOfficial: true, isInternal: false })).toBe(
      true,
    );
    expect(isTrustedApplication({ type: 'third_party', isOfficial: false, isInternal: true })).toBe(
      true,
    );
  });

  it('does not trust an application with no staff trust fields', () => {
    expect(isTrustedApplication({})).toBe(false);
    expect(isTrustedApplication({ type: '', isOfficial: false, isInternal: false })).toBe(false);
    expect(isTrustedApplication({ type: null, isOfficial: null, isInternal: null })).toBe(false);
  });

  it('keeps official branding, consent skip, and scope presentation in agreement', () => {
    expect(presentations({ type: 'first_party', status: 'active' })).toEqual({
      trusted: true,
      consentMode: 'sign-in',
      showsExternalPermissions: false,
      presentsEveryScope: true,
    });
    expect(
      presentations({
        type: 'third_party',
        status: 'active',
        isOfficial: false,
        isInternal: false,
      }),
    ).toEqual({
      trusted: false,
      consentMode: 'consent',
      showsExternalPermissions: true,
      presentsEveryScope: false,
    });
  });
});
