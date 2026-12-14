/**
 * The `reputation:*` scopes are deprecated spellings of the `ethos:*` ones. Each
 * pair must authorize exactly the same thing wherever a scope is compared — a
 * credential granted before the rename, a token minted after it, and any mix.
 */

import {
  APPLICATION_SCOPES,
  canonicalScope,
  includesScope,
  intersectScopes,
  isPrivilegedScope,
  LEGACY_SCOPE_ALIASES,
  unionValidScopes,
} from '../applicationScopes';
import { hasServiceAuthority } from '../serviceAuthority';
import { hasExactRegisteredScopes } from '../serviceCredentialScopeRotations';

const PAIRS = Object.entries(LEGACY_SCOPE_ALIASES);

it('gives every ethos:* scope exactly one former spelling', () => {
  const current = APPLICATION_SCOPES.filter((scope) => scope.startsWith('ethos:'));

  expect(PAIRS.map(([, successor]) => successor).sort()).toEqual([...current].sort());
  expect(PAIRS.map(([former]) => former).sort()).toEqual(
    APPLICATION_SCOPES.filter((scope) => scope.startsWith('reputation:')).sort(),
  );
});

describe.each(PAIRS)('%s = %s', (former, successor) => {
  it('satisfies a check for either spelling', () => {
    for (const held of [former, successor]) {
      for (const required of [former, successor]) {
        expect(includesScope([held], required)).toBe(true);
        expect(hasServiceAuthority({ authority: 'external', scopes: [held] }, required)).toBe(true);
      }
    }
  });

  it('is privileged under both spellings', () => {
    expect(isPrivilegedScope(former)).toBe(true);
    expect(isPrivilegedScope(successor)).toBe(true);
  });

  it('survives an intersection across spellings, keeping the credential own', () => {
    expect(intersectScopes([former], [successor])).toEqual([former]);
    expect(intersectScopes([successor], [former])).toEqual([successor]);
    expect(intersectScopes([former, successor], [successor])).toEqual([former]);
  });

  it('is one grant in a union, the canonical list first', () => {
    expect(unionValidScopes([successor], [former])).toEqual([successor]);
  });

  it('matches a registered rotation lane written in the current spelling', () => {
    expect(hasExactRegisteredScopes([former], [successor])).toBe(true);
  });
});

it('widens nothing: an alias is not any other scope', () => {
  expect(includesScope(['reputation:write'], 'ethos:moderation:apply')).toBe(false);
  expect(includesScope(['reputation:moderation:apply'], 'ethos:write')).toBe(false);
  expect(includesScope(['reputation:lease:write'], 'ethos:write')).toBe(false);
  expect(canonicalScope('files:write')).toBe('files:write');
});
