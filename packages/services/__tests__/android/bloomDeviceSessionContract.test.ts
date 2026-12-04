/**
 * The Bloom client of the shared device session and the Oxy identity
 * (`@oxy.so/core`'s `bloom/Sources/OxyDeviceSession/ContentProviderPort.bloom`) speaks the protocol
 * of the Kotlin providers this package hosts, and nothing else.
 *
 * The Bloom side is a second client of the same wire, so it must not drift from the first: the
 * authorities in the same order, the methods and the keys of `OxyDeviceSessionProvider`, the
 * identity provider's, and the allow-list entry of an app that is not an Expo one
 * (`ai.gemies.app`). This reads source text, as `sharedDeviceSessionSeparation.test.ts` does: the
 * provider and Binder boundaries themselves need a device.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isInvalidSessionError } from '../../src/ui/utils/errorHandlers';

const PKG_ROOT = resolve(__dirname, '../..');
const read = (path: string): string => readFileSync(resolve(PKG_ROOT, path), 'utf8');

const BLOOM = read('../core/bloom/Sources/OxyDeviceSession/ContentProviderPort.bloom');
const PROVIDER = read('android/src/main/java/so/oxy/devicesession/OxyDeviceSessionProvider.kt');
const STORE = read('android/src/main/java/so/oxy/devicesession/OxyDeviceSessionStore.kt');
const MODULE = read('android/src/main/java/so/oxy/devicesession/OxyDeviceSessionModule.kt');
const IDENTITY = read('android/src/main/java/so/oxy/identity/OxyIdentityModule.kt');
const POLICY = read('android/src/main/java/so/oxy/security/OxyCallerPolicy.kt');
const PERMISSIONS = read('plugins/withOxySharedPermissions.js');

/** The string list `let NAME: [String] = [ "a", "b", ]` of the Bloom file. */
function bloomList(name: string): string[] {
  const match = new RegExp(`let ${name}: \\[String\\] = \\[([^\\]]*)\\]`).exec(BLOOM);
  if (!match) throw new Error(`${name} is not in ContentProviderPort.bloom`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** The string `let NAME = "value"` of the Bloom file. */
function bloomString(name: string): string {
  const match = new RegExp(`let ${name} = "([^"]*)"`).exec(BLOOM);
  if (!match) throw new Error(`${name} is not in ContentProviderPort.bloom`);
  return match[1];
}

/** The string `const val NAME = "value"` of a Kotlin file. */
function kotlinString(source: string, name: string): string {
  const match = new RegExp(`const val ${name} = "([^"]*)"`).exec(source);
  if (!match) throw new Error(`${name} is not in the Kotlin source`);
  return match[1];
}

/** The authorities of `listOf("...", ...)` after `NAME =` in a Kotlin file. */
function kotlinList(source: string, name: string): string[] {
  const match = new RegExp(`${name} = listOf\\(([^)]*)\\)`).exec(source);
  if (!match) throw new Error(`${name} is not in the Kotlin source`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe('the Bloom device-session client speaks the providers of this package', () => {
  it('sweeps the same hosts in the same order', () => {
    const kotlin = kotlinList(MODULE, 'HOST_AUTHORITIES');
    expect(kotlin).toHaveLength(4);
    expect(bloomList('DEVICE_SESSION_AUTHORITIES')).toEqual(kotlin);
  });

  it('asks the same Commons identity authorities in the same order', () => {
    const kotlin = kotlinList(IDENTITY, 'COMMONS_AUTHORITIES');
    expect(kotlin).toHaveLength(2);
    expect(bloomList('IDENTITY_AUTHORITIES')).toEqual(kotlin);
  });

  it('calls the methods and reads the keys of OxyDeviceSessionProvider', () => {
    expect(bloomString('DEVICE_SESSION_METHOD_READ')).toBe(kotlinString(PROVIDER, 'METHOD_READ'));
    expect(bloomString('DEVICE_SESSION_METHOD_WRITE')).toBe(kotlinString(PROVIDER, 'METHOD_WRITE'));
    expect(bloomString('DEVICE_SESSION_METHOD_CLEAR')).toBe(kotlinString(PROVIDER, 'METHOD_CLEAR'));
    expect(bloomString('DEVICE_SESSION_KEY_OK')).toBe(kotlinString(PROVIDER, 'KEY_OK'));
    expect(bloomString('DEVICE_SESSION_KEY_STATUS')).toBe(kotlinString(PROVIDER, 'KEY_STATUS'));
    expect(bloomString('DEVICE_SESSION_KEY_REASON')).toBe(kotlinString(PROVIDER, 'KEY_REASON'));
    expect(bloomString('DEVICE_SESSION_STATUS_PRESENT')).toBe(
      kotlinString(PROVIDER, 'STATUS_PRESENT'),
    );
    expect(bloomString('DEVICE_SESSION_STATUS_ABSENT')).toBe(
      kotlinString(PROVIDER, 'STATUS_ABSENT'),
    );
    expect(bloomString('DEVICE_SESSION_STATUS_UNAVAILABLE')).toBe(
      kotlinString(PROVIDER, 'STATUS_UNAVAILABLE'),
    );
    expect(bloomString('DEVICE_SESSION_KEY_DEVICE_ID')).toBe(kotlinString(STORE, 'KEY_DEVICE_ID'));
    expect(bloomString('DEVICE_SESSION_KEY_DEVICE_SECRET')).toBe(
      kotlinString(STORE, 'KEY_DEVICE_SECRET'),
    );
  });

  it('calls the methods and reads the keys of the identity provider', () => {
    expect(bloomString('IDENTITY_METHOD_DESCRIBE')).toBe(kotlinString(IDENTITY, 'METHOD_DESCRIBE'));
    expect(bloomString('IDENTITY_METHOD_PROVE_IDENTITY')).toBe(
      kotlinString(IDENTITY, 'METHOD_PROVE_IDENTITY'),
    );
    expect(bloomString('IDENTITY_KEY_VERSION')).toBe(kotlinString(IDENTITY, 'KEY_VERSION'));
    expect(bloomString('IDENTITY_KEY_PUBLIC_KEY')).toBe(kotlinString(IDENTITY, 'KEY_PUBLIC_KEY'));
    expect(bloomString('IDENTITY_KEY_CHALLENGE')).toBe(kotlinString(IDENTITY, 'KEY_CHALLENGE'));
    expect(bloomString('IDENTITY_KEY_SIGNATURE')).toBe(kotlinString(IDENTITY, 'KEY_SIGNATURE'));
    expect(bloomString('IDENTITY_KEY_TIMESTAMP')).toBe(kotlinString(IDENTITY, 'KEY_TIMESTAMP'));
  });

  it('names every authority in the `<queries>` the permissions plugin emits', () => {
    const queried = [
      ...PERMISSIONS.matchAll(/'(so\.oxy\.[a-z.]+\.(?:identity|devicesession))'/g),
    ].map((m) => m[1]);
    for (const authority of [
      ...bloomList('DEVICE_SESSION_AUTHORITIES'),
      ...bloomList('IDENTITY_AUTHORITIES'),
    ]) {
      expect(queried).toContain(authority);
    }
  });

  it('is an allow-listed caller as Gemies (prod and dev)', () => {
    expect(POLICY).toContain('"ai.gemies.app"');
    expect(POLICY).toContain('"ai.gemies.app.dev"');
  });

  it('signs out on a 401 only: the status services reads as an invalid session', () => {
    // `SignOut.bloom` reads the status; services' `logout()` reads it and, besides, the error's text
    // (`Session not found`...), which a native host does not see. The statuses agree.
    expect(isInvalidSessionError({ status: 401, message: 'HTTP 401: Invalid session' })).toBe(true);
    for (const status of [400, 404, 429, 500, 503]) {
      expect(isInvalidSessionError({ status, message: `HTTP ${status}: nope` })).toBe(false);
    }
    expect(isInvalidSessionError(new Error('Network request failed'))).toBe(false);
  });
});
