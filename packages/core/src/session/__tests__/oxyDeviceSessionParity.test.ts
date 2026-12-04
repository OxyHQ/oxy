/**
 * The shared device credential decisions of `bloom/Sources/OxyDeviceSession/SharedCredential.bloom`
 * against core's TypeScript ones (`sharedDeviceCredential.ts`).
 *
 * The table is the one of `bloom/Sources/Conformance/DeviceChecks.bloom` (`decisionLines`), run here
 * through the real `decideSharedDeviceJoin`, `decideSharedDevicePublish` and
 * `normalizeSharedDeviceSessionRead`. Both print the `device join` and `device publish decision`
 * lines of `bloom/conformance/device.txt`; `bloom/conformance/run.sh` holds the Bloom program to the
 * same file on TypeScript and on the JVM, so all three agree. A secret is printed as its length.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PersistedAuthState } from '../authStateStore';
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

function shownJoin(
  local: PersistedAuthState | null,
  shared: SharedDeviceCredentialRead,
): string {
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

const expected = readFileSync(join(__dirname, '../../../bloom/conformance/device.txt'), 'utf8')
  .split('\n')
  .filter((line) => /^device (join|publish decision)/.test(line));

describe('OxyDeviceSession (Bloom) agrees with the TypeScript shared device credential', () => {
  it('decides the same join and publish for the same slot', () => {
    expect(lines()).toEqual(expected);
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
