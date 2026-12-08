/**
 * The shared device credential decisions of `bloom/lib/OxyDeviceSession/SharedCredential.bloom`
 * against core's TypeScript ones (`sharedDeviceCredential.ts`).
 *
 * The table is the one of `bloom/conformance/Conformance/DeviceChecks.bloom` (`decisionLines`), run here
 * through the real `decideSharedDeviceJoin`, `decideSharedDevicePublish` and
 * `normalizeSharedDeviceSessionRead`. Both print the `device join` and `device publish decision`
 * lines of `bloom/conformance/device.txt`; `bloom/conformance/run.sh` holds the Bloom program to the
 * same file on TypeScript and on the JVM, so all three agree. A secret is printed as its length.
 *
 * The `device signout` lines are run through the real `SessionClient.signOut` (the request it sends
 * and whether it ends the device's last account), classified the way services' `logout()` does
 * (`useAuthOperations.ts`): a 401 is an invalid session (`isInvalidSessionError`, pinned on its own
 * side in `packages/services/__tests__/android/bloomDeviceSessionContract.test.ts`), accounts left
 * mean the person stays signed in as the account the server elects, any other failure revoked
 * nothing. The one case left out is a 2xx that is not a device state: TS discards it and carries
 * on, the native host calls it failed (documented in `SignOut.bloom`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PersistedAuthState } from '../authStateStore';
import { SessionClient, type SessionClientHost } from '../SessionClient';
import {
  decideSharedDeviceJoin,
  decideSharedDevicePublish,
  normalizeSharedDeviceSessionRead,
  type SharedDeviceCredential,
  type SharedDeviceCredentialRead,
} from '../sharedDeviceCredential';

const credential = (deviceId: string, deviceSecret: string): SharedDeviceCredential => ({
  deviceId,
  deviceSecret,
});
const shown = (c: SharedDeviceCredential): string => `${c.deviceId}/<${c.deviceSecret.length}>`;

function shownJoin(local: PersistedAuthState | null, shared: SharedDeviceCredentialRead): string {
  const decision = decideSharedDeviceJoin(local, shared);
  return decision.action === 'adopt'
    ? `adopt ${shown(decision.credential)}`
    : `skip ${decision.reason}`;
}

function shownPublish(proven: SharedDeviceCredential, shared: SharedDeviceCredentialRead): string {
  const decision = decideSharedDevicePublish(proven, shared);
  return decision.action === 'publish' ? 'publish' : `skip ${decision.reason}`;
}

function lines(): string[] {
  const d1k1: PersistedAuthState = {
    sessionId: 's',
    userId: 'u',
    deviceId: 'd1',
    deviceSecret: 'k1',
  };
  const noSecret: PersistedAuthState = { sessionId: 's', userId: 'u', deviceId: 'd1' };
  const nothing: PersistedAuthState = { sessionId: '', userId: '' };
  const slot: SharedDeviceCredentialRead = { state: 'present', credential: credential('d2', 'k2') };
  const proven = credential('d1', 'k2');
  const present = (c: SharedDeviceCredential): SharedDeviceCredentialRead => ({
    state: 'present',
    credential: c,
  });
  const unavailable: SharedDeviceCredentialRead = { state: 'unavailable', cause: new Error('X') };
  return [
    `device join no local state, slot present: ${shownJoin(null, slot)}`,
    `device join local credential: ${shownJoin(d1k1, slot)}`,
    `device join local id without secret: ${shownJoin(noSecret, slot)}`,
    `device join empty local state: ${shownJoin(nothing, slot)}`,
    `device join slot empty: ${shownJoin(null, { state: 'absent' })}`,
    `device join slot unreadable: ${shownJoin(null, unavailable)}`,
    `device join no slot: ${shownJoin(null, { state: 'unsupported' })}`,
    `device publish decision, slot empty: ${shownPublish(proven, { state: 'absent' })}`,
    `device publish decision, same device newer secret: ${shownPublish(proven, present(credential('d1', 'k1')))}`,
    `device publish decision, same secret: ${shownPublish(proven, present(credential('d1', 'k2')))}`,
    `device publish decision, another device: ${shownPublish(proven, present(credential('d9', 'k9')))}`,
    `device publish decision, slot unreadable: ${shownPublish(proven, unavailable)}`,
    `device publish decision, no slot: ${shownPublish(proven, { state: 'unsupported' })}`,
  ];
}

/** The `HttpService` error of a refused call: its status in the message and on the error. */
const refused = (status: number, message: string) =>
  Object.assign(new Error(`HTTP ${status}: ${message}`), { status });

const deviceState = (accounts: string[]) => ({
  state: {
    deviceId: 'd1',
    accounts: accounts.map((accountId) => ({
      accountId,
      sessionId: `s-${accountId}`,
      authuser: 0,
    })),
    activeAccountId: accounts[0] ?? null,
    revision: 2,
    updatedAt: 1,
  },
  activeToken: null,
});

/** `{accountId:"a1"}`, the way the Bloom conformance prints a body. */
const shownBody = (body: unknown): string =>
  `{${Object.entries(body as Record<string, unknown>)
    .map(([key, value]) => `${key}:${JSON.stringify(value)}`)
    .join(',')}}`;

class TestClient extends SessionClient {
  public apply(raw: unknown): boolean {
    return this.applyState(raw);
  }
}

/** One removal of `a1` from a device that holds a1 and a2, through the real client. */
async function signOutLine(name: string, answer: () => unknown): Promise<string> {
  let request = 'nothing sent';
  let ended = false;
  const host: SessionClientHost = {
    makeRequest: async <T>(method: string, url: string, data?: unknown) => {
      request = `${method} ${url} ${shownBody(data)}`;
      return answer() as T;
    },
    getBaseURL: () => 'http://test.invalid',
    getAccessToken: () => 't',
    getDeviceCredential: () => null,
    onTokensChanged: () => () => undefined,
    setTokens: () => undefined,
    getCurrentAccountId: () => null,
  };
  const client = new TestClient(host, {
    onFullExplicitSignOut: async () => {
      ended = true;
    },
  });
  // Revision 1: the removal's answer (revision 2) is the newer state.
  client.apply({ ...deviceState(['a1', 'a2']).state, revision: 1 });
  let verdict: string;
  try {
    await client.signOut({ accountId: 'a1' });
    verdict = ended ? 'ended' : 'still signed in';
  } catch (error) {
    verdict = (error as { status?: number }).status === 401 ? 'invalid session' : 'failed';
  }
  return `device signout ${name}: ${request} -> ${verdict}`;
}

async function signOutLines(): Promise<string[]> {
  return [
    await signOutLine('the only account', () => deviceState([])),
    await signOutLine('one of two accounts', () => deviceState(['a2'])),
    await signOutLine('an invalid session', () => {
      throw refused(401, 'Invalid session');
    }),
    await signOutLine('the server fails', () => {
      throw refused(500, 'Server error');
    }),
    await signOutLine('the account is not on the device', () => {
      throw refused(404, 'Not on this device');
    }),
    await signOutLine('no connection', () => {
      throw new Error('Network request failed');
    }),
  ];
}

const deviceLines = readFileSync(
  join(__dirname, '../../../bloom/conformance/device.txt'),
  'utf8',
).split('\n');
const expected = deviceLines.filter((line) => /^device (join|publish decision)/.test(line));
const expectedSignOut = deviceLines.filter(
  (line) =>
    line.startsWith('device signout ') && !line.includes('an answer that is no device state'),
);

describe('OxyDeviceSession (Bloom) agrees with the TypeScript shared device credential', () => {
  it('decides the same join and publish for the same slot', () => {
    expect(lines()).toEqual(expected);
  });

  it('signs out as the real SessionClient does, and decides the same afterwards', async () => {
    expect(await signOutLines()).toEqual(expectedSignOut);
  });

  it('narrows the answers the Kotlin provider client reads the way the Bloom one does', () => {
    // `sharedRead(ofHostAnswer:)`: only a complete `present` is a credential, and nothing a host
    // says that this build does not know is ever `absent`.
    const state = (raw: unknown) => normalizeSharedDeviceSessionRead(raw).state;
    expect(state({ status: 'present', deviceId: 'd1', deviceSecret: 'k1' })).toBe('present');
    expect(state({ status: 'present', deviceId: 'd1' })).toBe('unavailable');
    expect(state({ status: 'absent' })).toBe('absent');
    expect(state({ status: 'unavailable', reason: 'AEADBadTagException' })).toBe('unavailable');
    expect(state({ status: 'newer' })).toBe('unavailable');
    expect(state({})).toBe('unavailable');
  });
});
