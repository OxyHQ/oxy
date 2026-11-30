import { sameTokenSession } from '../../bloom/Sources/OxyCore/TokenClaims';
import { laneClaimsOf } from '../tokenClaims';

/** An unsigned JWT carrying `payload`: the lane decodes, it never verifies. */
function jwt(payload: unknown): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(payload)}.sig`;
}

describe('the credential lane reads decoded claims as JS compares them', () => {
  it('keeps each JSON kind apart', () => {
    const claims = laneClaimsOf(
      jwt({ exp: 10, userId: 'a', id: null, sub: 7, type: true, aud: ['x'], act: { sub: 'op' } }),
    );
    expect(claims?.exp).toEqual({ kind: 'number', _0: 10 });
    expect(claims?.userId).toEqual({ kind: 'text', _0: 'a' });
    expect(claims?.id).toEqual({ kind: 'empty' });
    expect(claims?.sub).toEqual({ kind: 'number', _0: 7 });
    expect(claims?.type).toEqual({ kind: 'flag', _0: true });
    expect(claims?.aud).toEqual({ kind: 'composite' });
    expect(claims?.actorSub).toEqual({ kind: 'text', _0: 'op' });
    expect(claims?.sessionId).toEqual({ kind: 'absent' });
    expect(claims?.scopesJSON).toBeUndefined();
  });

  it('has no claims for an opaque token', () => {
    expect(laneClaimsOf('opaque')).toBeUndefined();
  });

  it('never matches a service token on an array claim, as `typeof === "string"` did', () => {
    const service = { type: 'service', appId: 'p', credentialId: 'c', ownerAccountId: 'o' };
    const a = jwt({ ...service, environment: 'prod', aud: ['api'], iss: 'oxy', scopes: ['r'] });
    const b = jwt({
      ...service,
      environment: 'prod',
      aud: ['api'],
      iss: 'oxy',
      scopes: ['r'],
      n: 1,
    });
    expect(sameTokenSession(a, b, laneClaimsOf)).toBe(false);
    const c = jwt({ ...service, environment: 'prod', aud: 'api', iss: 'oxy', scopes: ['r'] });
    const d = jwt({ ...service, environment: 'prod', aud: 'api', iss: 'oxy', scopes: ['r'], n: 1 });
    expect(sameTokenSession(c, d, laneClaimsOf)).toBe(true);
    const e = jwt({ ...service, environment: 'prod', aud: 'api', iss: 'oxy', scopes: ['w'] });
    expect(sameTokenSession(c, e, laneClaimsOf)).toBe(false);
  });

  it('refuses a user claim that is not a string, as the TypeScript lane did', () => {
    const a = jwt({ userId: 'a', sessionId: 5 });
    const b = jwt({ userId: 'a', sessionId: 5, exp: 9 });
    expect(sameTokenSession(a, b, laneClaimsOf)).toBe(false);
    expect(sameTokenSession(a, a, laneClaimsOf)).toBe(true);
  });
});
