/**
 * OxySession's sign-in commit and its private-API gates (`bloom/Sources/OxyCore/Session.bloom`),
 * as the TypeScript build ships them (`src/bloom`), against the rules they port:
 *
 * - services' `handleWebSession` → `commitSession` (device lane, account mode): the grant must
 *   carry the session, the bearer and the account; the bearer is planted first; the credential is
 *   written only when the grant carries the device id and secret, and a failed write is not a
 *   failed sign-in; the sign-out marker is released last;
 * - `useOxy()`'s `canUsePrivateApi` / `isPrivateApiPending`, with the bearer's subject read as a
 *   real `OxyServices` reads it (`oxy.session.userId`) and `hasKnownSubjectMismatch`.
 *
 * `bloom/conformance/run.sh` holds the Kotlin build to the same lines as this one
 * (`CommitChecks.bloom`).
 */
import { OxyServices } from '../../OxyServices';
import { laneClaimsOf } from '../../utils/tokenClaims';
import {
  OxyCredentials$accessToken,
  OxySession,
  type CredentialStore,
  type DeviceTokenMinter,
  type FirstFactor,
  type MintReply,
  type PersistedAuthState,
  SessionGrant$$init$raw,
  type SignInFailure,
} from '../../bloom';

/** 2026-12-02T00:00:00Z. */
const NOW_MS = 1796169600000;

const b64url = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** An unsigned JWT with `claims`, valid an hour past NOW_MS. */
const jwt = (claims: Record<string, unknown>): string =>
  `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ exp: NOW_MS / 1000 + 3600, ...claims })}.`;

const FIELDS = [
  'sessionId',
  'userId',
  'deviceId',
  'deviceSecret',
  'accessToken',
  'expiresAt',
] as const;
const same = (a: PersistedAuthState | undefined, b: PersistedAuthState | undefined): boolean =>
  a === b || (!!a && !!b && FIELDS.every((field) => a[field] === b[field]));

class FakeStore {
  state: PersistedAuthState | undefined;
  suppressed = false;
  failWrites = false;
  firstFactor: FirstFactor | undefined;

  constructor(state?: PersistedAuthState) {
    this.state = state;
  }

  asStore(): CredentialStore {
    return {
      self: this,
      w: {
        load: async () => (this.state ? { ...this.state } : undefined),
        save: async (_self, state) => this.write(state),
        saveIfCurrent: async (_self, next, expected) =>
          same(this.state, expected) ? this.write(next) : false,
        isSignInSuppressed: async () => this.suppressed,
        suppressSignIn: async (_self, expected) => {
          if (!same(this.state, expected)) return false;
          this.suppressed = true;
          return true;
        },
        signedIn: async (_self, state, firstFactor) => {
          this.firstFactor = firstFactor;
          return this.write(state);
        },
        allowSignIn: async () => {
          if (this.failWrites) return false;
          this.suppressed = false;
          return true;
        },
      },
    };
  }

  private write(state: PersistedAuthState): boolean {
    if (this.failWrites) return false;
    this.state = { ...state };
    return true;
  }
}

/** A minter that answers `reply`; `during` runs while the call is out. */
function minter(reply: MintReply, during?: () => Promise<void>): DeviceTokenMinter {
  return {
    self: null,
    w: {
      mintToken: async () => {
        await during?.();
        return reply;
      },
    },
  };
}

const UNREACHABLE: MintReply = { kind: 'unreachable' };

function session(store: FakeStore, mint: DeviceTokenMinter = minter(UNREACHABLE)): OxySession {
  return new OxySession(store.asStore(), mint, laneClaimsOf, () => NOW_MS, true);
}

const NEW_BEARER = jwt({ userId: 'u9', sessionId: 's9' });

/** The server's answer to a sign-in for u9 (`SessionLoginResponse`). */
const loginResponse = (device: boolean): Record<string, unknown> => ({
  sessionId: 's9',
  accessToken: NEW_BEARER,
  expiresAt: '2026-12-02T01:00:00.000Z',
  ...(device ? { deviceId: 'd9', deviceSecret: 'k9' } : {}),
  user: { id: 'u9', username: 'nine' },
});

const held: PersistedAuthState = {
  sessionId: 's1',
  userId: 'u1',
  deviceId: 'd1',
  deviceSecret: 'k1',
};

/** `useOxy()`'s gates, from its own inputs (OxyContext.tsx; `tokenReady` is a render gate). */
function useOxyGates(
  authResolved: boolean,
  userId: string | undefined,
  bearer: string | undefined,
) {
  const oxy = new OxyServices({ baseURL: 'http://127.0.0.1:1' });
  if (bearer) oxy.session.setAccessToken(bearer);
  const hasAccessToken = Boolean(oxy.session.accessToken);
  const bearerSubject = oxy.session.userId ?? null;
  const isAuthenticated = userId !== undefined;
  const subjectMismatch = !!userId && bearerSubject !== null && userId !== bearerSubject;
  return {
    canUsePrivateApi: authResolved && isAuthenticated && hasAccessToken && !subjectMismatch,
    isPrivateApiPending: !authResolved || (isAuthenticated && (!hasAccessToken || subjectMismatch)),
    bearerSubject,
  };
}

async function gatesOf(s: OxySession) {
  return {
    canUsePrivateApi: s.canUsePrivateApi,
    isPrivateApiPending: s.isPrivateApiPending,
    bearerSubject: s.bearerSubject ?? null,
  };
}

describe('OxySession private-API gates', () => {
  const warm = (accessToken: string): PersistedAuthState => ({
    ...held,
    accessToken,
    expiresAt: '2026-12-02T01:00:00.000Z',
  });

  it.each([
    ['the bearer names the account by userId', jwt({ userId: 'u1' })],
    ['the bearer names the account by id', jwt({ id: 'u1' })],
    ['the bearer names another account', jwt({ userId: 'u2' })],
    ['the bearer names nobody', jwt({ sessionId: 's1' })],
    ['the bearer is opaque', 'opaque-token'],
  ])('after a warm boot where %s, they are useOxy()’s', async (_name, bearer) => {
    const s = session(new FakeStore(warm(bearer)));
    await s.boot();
    expect(s.isAuthResolved).toBe(true);
    expect(await gatesOf(s)).toEqual(useOxyGates(true, 'u1', bearer));
  });

  it('before the boot and when signed out, they are useOxy()’s', async () => {
    const s = session(new FakeStore());
    expect(await gatesOf(s)).toEqual(useOxyGates(false, undefined, undefined));
    await s.boot();
    expect(await gatesOf(s)).toEqual(useOxyGates(true, undefined, undefined));
  });

  it('a sign-out closes them and tells an observer', async () => {
    const s = session(new FakeStore(warm(jwt({ userId: 'u1' }))));
    await s.boot();
    const seen: string[] = [];
    s.$subscribe(['userId', 'hasAccessToken'], () =>
      seen.push(`${s.userId ?? '-'} ${s.hasAccessToken}`),
    );
    await s.signOut();
    expect(await gatesOf(s)).toEqual(useOxyGates(true, undefined, undefined));
    expect(seen.at(-1)).toBe('- false');
  });
});

describe('OxySession.commit', () => {
  it('plants the bearer, writes the credential with how the person signed in, releases the marker', async () => {
    const store = new FakeStore();
    store.suppressed = true;
    const s = session(store);
    const seen: string[] = [];
    s.$subscribe(['userId'], () => seen.push(s.userId ?? '-'));

    await s.commit(SessionGrant$$init$raw(loginResponse(true)), 'emailCode');

    expect(await OxyCredentials$accessToken(s.credentials)).toBe(NEW_BEARER);
    expect(store.state).toEqual({
      sessionId: 's9',
      userId: 'u9',
      deviceId: 'd9',
      deviceSecret: 'k9',
      accessToken: NEW_BEARER,
      expiresAt: '2026-12-02T01:00:00.000Z',
    });
    expect(store.firstFactor).toBe('emailCode');
    expect(store.suppressed).toBe(false);
    expect([s.sessionId, s.userId, s.isAuthResolved]).toEqual(['s9', 'u9', true]);
    expect(await gatesOf(s)).toEqual(useOxyGates(true, 'u9', NEW_BEARER));
    expect(seen).toEqual(['u9']);
  });

  it('leaves the stored credential alone when the grant carries none', async () => {
    const store = new FakeStore(held);
    const s = session(store);
    await s.commit(SessionGrant$$init$raw(loginResponse(false)), 'password');
    expect(store.state).toEqual(held);
    expect(store.firstFactor).toBeUndefined();
    expect(s.userId).toBe('u9');
    expect(s.canUsePrivateApi).toBe(true);
  });

  it('is still a sign-in when the store refuses the write', async () => {
    const store = new FakeStore();
    store.failWrites = true;
    const s = session(store);
    await s.commit(SessionGrant$$init$raw(loginResponse(true)), 'signup');
    expect(store.state).toBeUndefined();
    expect(s.userId).toBe('u9');
    expect(await OxyCredentials$accessToken(s.credentials)).toBe(NEW_BEARER);
  });

  it.each([
    ['no bearer', { sessionId: 's9', user: { id: 'u9' } }],
    ['no session', { accessToken: NEW_BEARER, user: { id: 'u9' } }],
    ['an empty session', { sessionId: '', accessToken: NEW_BEARER, user: { id: 'u9' } }],
    ['no account', { sessionId: 's9', accessToken: NEW_BEARER }],
    ['an account without an id', { sessionId: 's9', accessToken: NEW_BEARER, user: {} }],
  ])('refuses a grant with %s and changes nothing (handleWebSession)', async (_name, raw) => {
    const store = new FakeStore(held);
    store.suppressed = true;
    const s = session(store);
    await expect(s.commit(SessionGrant$$init$raw(raw), 'emailCode')).rejects.toMatchObject({
      code: 'invalid_session_grant',
      status: 0,
    } satisfies Partial<SignInFailure>);
    expect(store.state).toEqual(held);
    expect(store.suppressed).toBe(true);
    expect(await OxyCredentials$accessToken(s.credentials)).toBeUndefined();
    expect([s.userId, s.isAuthResolved]).toEqual([undefined, false]);
  });

  it('wins over a boot whose mint was out when it landed', async () => {
    const store = new FakeStore(held);
    let s!: OxySession;
    const reply: MintReply = {
      kind: 'minted',
      _0: {
        accessToken: jwt({ userId: 'u1' }),
        expiresAt: '2026-12-02T00:15:00.000Z',
        nextDeviceSecret: 'k2',
        deviceId: 'd1',
        activeAccountId: 'u1',
        accounts: [{ accountId: 'u1', sessionId: 's1' }],
      },
    };
    s = session(
      store,
      minter(reply, () => s.commit(SessionGrant$$init$raw(loginResponse(true)), 'emailCode')),
    );
    const outcome = await s.boot();
    expect(outcome).toEqual({ kind: 'signedOut', _0: 'no_session' });
    expect([s.sessionId, s.userId]).toEqual(['s9', 'u9']);
    expect(await OxyCredentials$accessToken(s.credentials)).toBe(NEW_BEARER);
    expect(store.state?.deviceSecret).toBe('k9');
  });

  it('is not undone by the old session’s refused mint', async () => {
    const store = new FakeStore(held);
    let s!: OxySession;
    s = session(
      store,
      minter({ kind: 'failed', _0: 401, _1: '{"error":"no_active_session"}' }, () =>
        s.commit(SessionGrant$$init$raw(loginResponse(false)), 'password'),
      ),
    );
    await s.boot();
    expect(store.suppressed).toBe(false);
    expect(s.userId).toBe('u9');
    expect(s.canUsePrivateApi).toBe(true);
  });
});
