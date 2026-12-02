/**
 * OxySession (`bloom/Sources/OxyCore/Session.bloom`) against core's TypeScript cold boot.
 *
 * The scenarios of `bloom/Sources/Conformance/SessionChecks.bloom`, run here through the real
 * `runSessionColdBoot` and `refreshDeviceSecretArm` on a real `OxyServices` (its HttpService
 * single-flight and session epoch), with only the network call (`devices.mintToken`) scripted.
 * Both print the lines of `bloom/conformance/session.txt`; `bloom/conformance/run.sh` holds the
 * Bloom program to the same file on TypeScript and on the JVM, so all three agree.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceTokenMintResponse } from '@oxy.so/contracts';
import { OxyServices } from '../../OxyServices';
import { refreshDeviceSecretArm, type DeviceSecretMintOutcome } from '../../session/refresh';
import type { AuthStateStore, PersistedAuthState } from '../../session/authStateStore';
import { runSessionColdBoot } from '../sessionColdBoot';

/** 2026-12-02T00:00:00Z, SESSION_NOW_MS. */
const NOW_MS = 1796169600000;
const NATIVE = { isWeb: false, isNative: true };

const FIELDS = [
  'sessionId',
  'userId',
  'deviceId',
  'deviceSecret',
  'accessToken',
  'expiresAt',
] as const;
const same = (a: PersistedAuthState | null, b: PersistedAuthState | null): boolean =>
  a === b || (!!a && !!b && FIELDS.every((field) => a[field] === b[field]));

/** FakeStore: a store in memory, with a switch for a write that fails. */
class FakeStore implements AuthStateStore {
  state: PersistedAuthState | null;
  suppressed = false;
  failWrites = false;

  constructor(state: PersistedAuthState | null) {
    this.state = state;
  }

  async load() {
    return this.state ? { ...this.state } : null;
  }

  async save(state: PersistedAuthState) {
    if (this.failWrites) return false;
    this.state = { ...state };
    return true;
  }

  async saveIfCurrent(
    state: PersistedAuthState,
    guard: { expectedState: PersistedAuthState | null },
  ) {
    if (this.failWrites || !same(this.state, guard.expectedState)) return false;
    this.state = { ...state };
    return true;
  }

  async clear() {
    this.state = null;
  }

  async isAutomaticIdentitySignInSuppressed() {
    return this.suppressed;
  }

  async setAutomaticIdentitySignInSuppressed(
    suppressed: boolean,
    guard?: { expectedState: PersistedAuthState },
  ) {
    if (guard && !same(this.state, guard.expectedState)) return false;
    this.suppressed = suppressed;
    return true;
  }
}

type Reply =
  | { kind: 'minted'; active: string | null }
  | { kind: 'failed'; status: number; body: string }
  | { kind: 'unreachable' };

const held = (deviceSecret?: string): PersistedAuthState => ({
  sessionId: 's1',
  userId: 'u1',
  deviceId: 'd1',
  ...(deviceSecret === undefined ? {} : { deviceSecret }),
});

const warm = (expiresAt: string): PersistedAuthState => ({
  ...held('k1'),
  accessToken: 'warm',
  expiresAt,
});

function mintResponse(active: string | null): DeviceTokenMintResponse {
  return {
    accessToken: 'fresh',
    expiresAt: '2026-12-02T00:15:00.000Z',
    nextDeviceSecret: 'k2',
    state: {
      deviceId: 'd1',
      accounts: [
        { accountId: 'u1', sessionId: 's1' },
        { accountId: 'u2', sessionId: 's2' },
      ],
      activeAccountId: active,
      revision: 1,
      updatedAt: NOW_MS,
    },
  } as unknown as DeviceTokenMintResponse;
}

/** An OxyServices whose mint answers `reply`, counting calls; `during` runs while it is out. */
function client(reply: Reply, during?: (oxy: OxyServices) => void) {
  const oxy = new OxyServices({ baseURL: 'http://127.0.0.1:1' });
  const calls = { count: 0 };
  jest.spyOn(oxy.devices, 'mintToken').mockImplementation(async () => {
    calls.count += 1;
    await Promise.resolve();
    during?.(oxy);
    if (reply.kind === 'minted') return mintResponse(reply.active);
    if (reply.kind === 'failed') throw { status: reply.status, message: reply.body };
    throw new TypeError('Network request failed');
  });
  return { oxy, calls };
}

const shownStore = (store: FakeStore): string =>
  store.state
    ? `store ${store.state.sessionId}/${store.state.userId} secret ${store.state.deviceSecret ?? '-'} token ${store.state.accessToken ?? '-'}, marker ${store.suppressed}`
    : `store empty, marker ${store.suppressed}`;

const shownMint = (outcome: DeviceSecretMintOutcome): string =>
  outcome.status === 'ok'
    ? `ok ${outcome.token} ${outcome.sessionId} ${outcome.userId}`
    : outcome.status;

async function bootLine(
  name: string,
  store: FakeStore,
  reply: Reply,
  requireServerVerdict = false,
): Promise<string> {
  const { oxy, calls } = client(reply);
  let shown = 'signed out no_session';
  await runSessionColdBoot({
    oxy,
    store,
    platform: NATIVE,
    requireServerVerdict,
    onSession: (session) => {
      shown = `session ${session.via} ${session.sessionId} ${session.userId}`;
    },
    onSignedOut: (reason) => {
      shown = `signed out ${reason}`;
    },
  });
  return `boot ${name}: ${shown}; ${shownStore(store)}; mints ${calls.count}; bearer ${oxy.http.getAccessToken() ?? '-'}`;
}

const failing = (status: number, body: string): Reply => ({ kind: 'failed', status, body });

async function lines(): Promise<string[]> {
  const out: string[] = [];
  const minted = (active: string | null): Reply => ({ kind: 'minted', active });

  out.push(await bootLine('empty store', new FakeStore(null), { kind: 'unreachable' }));
  out.push(
    await bootLine('device id without secret', new FakeStore(held()), { kind: 'unreachable' }),
  );
  out.push(
    await bootLine(
      'warm token valid',
      new FakeStore(warm('2026-12-02T01:00:00.000Z')),
      minted('u1'),
    ),
  );
  out.push(
    await bootLine(
      'warm token inside the lead',
      new FakeStore(warm('2026-12-02T00:00:30.000Z')),
      minted('u1'),
    ),
  );
  out.push(await bootLine('warm expiry unreadable', new FakeStore(warm('soon')), minted('u1')));
  out.push(
    await bootLine(
      'server verdict required',
      new FakeStore(warm('2026-12-02T01:00:00.000Z')),
      minted('u1'),
      true,
    ),
  );
  const marked = new FakeStore(warm('2026-12-02T01:00:00.000Z'));
  marked.suppressed = true;
  out.push(
    await bootLine(
      'signed out of this device',
      marked,
      failing(401, '{"error":"no_active_session"}'),
    ),
  );
  out.push(
    await bootLine('mint names another active account', new FakeStore(held('k1')), minted('u2')),
  );
  out.push(
    await bootLine('mint active account not listed', new FakeStore(held('k1')), minted('u9')),
  );
  out.push(
    await bootLine(
      '401 invalid secret',
      new FakeStore(held('k1')),
      failing(401, '{"error":"invalid_device_secret"}'),
    ),
  );
  out.push(
    await bootLine(
      '401 invalid secret, no session yet',
      new FakeStore({ sessionId: '', userId: '', deviceId: 'd1', deviceSecret: 'k1' }),
      failing(401, 'invalid_device_secret'),
    ),
  );
  out.push(
    await bootLine(
      '401 no active session',
      new FakeStore(held('k1')),
      failing(401, 'no_active_session'),
    ),
  );
  out.push(
    await bootLine(
      '401 from a proxy',
      new FakeStore(held('k1')),
      failing(401, '<html>Unauthorized</html>'),
    ),
  );
  out.push(
    await bootLine(
      '401 account not on device',
      new FakeStore(held('k1')),
      failing(401, 'account_not_on_device'),
    ),
  );
  out.push(await bootLine('429', new FakeStore(held('k1')), failing(429, 'rate limited')));
  out.push(await bootLine('503', new FakeStore(held('k1')), failing(503, 'unavailable')));
  out.push(await bootLine('unreachable', new FakeStore(held('k1')), { kind: 'unreachable' }));
  const readOnly = new FakeStore(held('k1'));
  readOnly.failWrites = true;
  out.push(await bootLine('rotated secret not stored', readOnly, minted('u1')));

  // A sign-out while the mint is out: nothing planted, only the rotated secret kept.
  const ending = new FakeStore(held('k1'));
  const late = client(minted('u1'), (oxy) => oxy.http.endSession());
  const ended = await refreshDeviceSecretArm({ oxy: late.oxy, store: ending });
  out.push(
    `mint signed out mid-mint: ${shownMint(ended)}; ${shownStore(ending)}; bearer ${late.oxy.http.getAccessToken() ?? '-'}`,
  );

  // Two mints at once share one call.
  const shared = new FakeStore(held('k1'));
  const once = client(minted('u1'));
  const [first, second] = await Promise.all([
    refreshDeviceSecretArm({ oxy: once.oxy, store: shared }),
    refreshDeviceSecretArm({ oxy: once.oxy, store: shared }),
  ]);
  out.push(
    `mint twice at once: ${shownMint(first)} / ${shownMint(second)}; mints ${once.calls.count}`,
  );
  return out;
}

describe('OxySession boots as core’s TypeScript cold boot does', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW_MS);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('prints session.txt', async () => {
    const expected = readFileSync(
      join(__dirname, '../../../bloom/conformance/session.txt'),
      'utf8',
    ).trimEnd();
    expect((await lines()).join('\n')).toBe(expected);
  });
});
