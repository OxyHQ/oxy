import { isTrustedApplication } from '@oxy.so/contracts/client';
import { availableCredentialScopes } from '../application-scopes';

const SCOPES = ['user:read', 'payments:read', 'files:app:write', 'alia:chat'];

function application(fields: {
  type: string;
  isOfficial?: boolean;
  isInternal?: boolean;
  status?: string;
}) {
  return {
    type: fields.type,
    isOfficial: fields.isOfficial ?? false,
    isInternal: fields.isInternal ?? false,
    status: fields.status ?? 'active',
    scopes: SCOPES,
  };
}

describe('Console credential scope presentation', () => {
  it('presents every scope for a first_party application', () => {
    const app = application({ type: 'first_party' });
    expect(isTrustedApplication(app)).toBe(true);
    expect(availableCredentialScopes(app, 'service')).toEqual(SCOPES);
  });

  it('presents only self-service scopes for an active third_party application', () => {
    const app = application({ type: 'third_party', status: 'active' });
    expect(isTrustedApplication(app)).toBe(false);
    expect(availableCredentialScopes(app, 'service')).toEqual(['payments:read', 'files:app:write']);
  });

  it('agrees with the trust predicate for a staff-official third_party application', () => {
    const app = application({ type: 'third_party', isOfficial: true, status: 'active' });
    expect(isTrustedApplication(app)).toBe(true);
    expect(availableCredentialScopes(app, 'service')).toEqual(SCOPES);
  });

  it('still presents every scope on a machine credential', () => {
    const app = application({ type: 'third_party', status: 'active' });
    expect(availableCredentialScopes(app, 'machine')).toEqual(SCOPES);
  });
});
