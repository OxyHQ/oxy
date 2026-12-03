/**
 * `runWebSessionColdBoot` with the web defaults — the boot a React-free web host
 * runs. `@oxy.so/services`' suites cover it with that package's platform parts
 * (`runProviderColdBoot`); these cover what core fills in when nothing is
 * injected: `navigator.onLine`, the address bar, no OAuth return leg and no
 * shared device credential slot.
 */

import type { AuthStateStore, PersistedAuthState } from '../../session/authStateStore';
import type { runSessionColdBoot } from '../sessionColdBoot';
import { runWebSessionColdBoot, type RunWebSessionColdBootOptions } from '../webSessionColdBoot';

type BootDeviceLanes = typeof runSessionColdBoot;
type DeviceLaneOptions = Parameters<BootDeviceLanes>[0];

function store(persisted: PersistedAuthState | null): AuthStateStore {
  return {
    load: jest.fn(async () => persisted),
    save: jest.fn(async () => undefined),
    clear: jest.fn(async () => undefined),
  } as unknown as AuthStateStore;
}

const credential: PersistedAuthState = { deviceId: 'd1', deviceSecret: 's1' } as PersistedAuthState;

function setGlobal(name: string, value: unknown): () => void {
  const had = Object.prototype.hasOwnProperty.call(globalThis, name);
  const previous = (globalThis as Record<string, unknown>)[name];
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => {
    if (had) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value: previous,
      });
    } else {
      delete (globalThis as Record<string, unknown>)[name];
    }
  };
}

function harness(
  overrides: Partial<RunWebSessionColdBootOptions> = {},
  deviceLanes: BootDeviceLanes = jest.fn(async (opts: DeviceLaneOptions) => {
    await opts.onSignedOut?.('no_session');
    return { kind: 'unauthenticated' } as never;
  }) as unknown as BootDeviceLanes,
) {
  const markAuthResolved = jest.fn();
  const setTokenReady = jest.fn();
  const commitSession = jest.fn(async () => undefined);
  const start = jest.fn(async () => undefined);
  const options: RunWebSessionColdBootOptions = {
    oxyServices: {} as RunWebSessionColdBootOptions['oxyServices'],
    authStore: store(credential),
    resolveSessionLane: async () => 'device',
    sessionClient: { start },
    syncDeviceCredentialToHost: jest.fn(async () => undefined),
    commitSession,
    markAuthResolved,
    setTokenReady,
    ...overrides,
    platform: { isWeb: () => true, runSessionColdBoot: deviceLanes, ...overrides.platform },
  };
  return { options, markAuthResolved, setTokenReady, commitSession, start, deviceLanes };
}

function laneOptions(deviceLanes: BootDeviceLanes): DeviceLaneOptions {
  const mock = deviceLanes as unknown as jest.Mock;
  expect(mock).toHaveBeenCalledTimes(1);
  return mock.mock.calls[0][0] as DeviceLaneOptions;
}

describe('runWebSessionColdBoot — web defaults', () => {
  it('reads navigator.onLine: only an explicit false skips the network lanes', async () => {
    const restore = setGlobal('navigator', { onLine: false });
    try {
      const offline = harness();
      await runWebSessionColdBoot(offline.options);
      expect(laneOptions(offline.deviceLanes).isOffline?.()).toBe(true);
    } finally {
      restore();
    }

    const restoreUnknown = setGlobal('navigator', {});
    try {
      const unknown = harness();
      await runWebSessionColdBoot(unknown.options);
      expect(laneOptions(unknown.deviceLanes).isOffline?.()).toBe(false);
    } finally {
      restoreUnknown();
    }
  });

  it('runs the device lanes as web, with no shared credential slot and a 12s deadline', async () => {
    const boot = harness();
    await runWebSessionColdBoot(boot.options);
    const lanes = laneOptions(boot.deviceLanes);
    expect(lanes.platform).toEqual({ isWeb: true, isNative: false });
    expect(lanes.sharedDeviceCredential).toBeUndefined();
    expect(lanes.overallDeadlineMs).toBe(12_000);
    expect(lanes.sessionMode).toBe('account');
    // Signed out with a credential on hand: the device socket still starts.
    expect(boot.start).toHaveBeenCalledTimes(1);
    expect(boot.markAuthResolved).toHaveBeenCalled();
  });

  it('commits the session the device lanes restore, without activating it', async () => {
    const deviceLanes = jest.fn(async (opts: DeviceLaneOptions) => {
      await opts.onSession?.({
        sessionId: 'sess-1',
        accessToken: 'token-1',
        userId: 'user-1',
        state: undefined,
        via: 'device-secret-mint',
      } as never);
      return { kind: 'session' } as never;
    }) as unknown as BootDeviceLanes;
    const boot = harness({}, deviceLanes);
    await runWebSessionColdBoot(boot.options);
    expect(boot.commitSession).toHaveBeenCalledWith(
      { sessionId: 'sess-1', accessToken: 'token-1', userId: 'user-1', deviceState: undefined },
      { activate: false },
    );
    expect(boot.markAuthResolved).toHaveBeenCalled();
  });

  it('resolves signed out before the registry answers when the origin holds nothing', async () => {
    let answer: (lane: 'device' | 'oauth') => void = () => undefined;
    const lane = new Promise<'device' | 'oauth'>((resolve) => {
      answer = resolve;
    });
    const boot = harness({ authStore: store(null), resolveSessionLane: () => lane });
    const done = runWebSessionColdBoot(boot.options);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(boot.markAuthResolved).toHaveBeenCalled();
    expect(boot.deviceLanes).not.toHaveBeenCalled();
    answer('device');
    await done;
    expect(boot.deviceLanes).not.toHaveBeenCalled();
  });

  it('accepts a fresh OAuth classification even if the native connectivity probe is pending', async () => {
    const boot = harness({
      resolveSessionLane: async () => 'oauth',
      platform: { isWeb: () => false, probeNativeOffline: () => new Promise(() => {}) },
    });
    await runWebSessionColdBoot(boot.options);
    expect(boot.markAuthResolved).toHaveBeenCalled();
    expect(boot.setTokenReady).toHaveBeenLastCalledWith(true);
    expect(boot.deviceLanes).not.toHaveBeenCalled();
  });

  it('never uses a stored credential for an app the registry classifies OAuth-only', async () => {
    const boot = harness({ resolveSessionLane: async () => 'oauth' });
    await runWebSessionColdBoot(boot.options);
    expect(boot.deviceLanes).not.toHaveBeenCalled();
    expect(boot.setTokenReady).toHaveBeenLastCalledWith(true);
  });

  it('fails closed when the registry cannot be asked', async () => {
    const boot = harness({
      resolveSessionLane: async () => {
        throw new Error('offline');
      },
    });
    await runWebSessionColdBoot(boot.options);
    expect(boot.deviceLanes).not.toHaveBeenCalled();
    expect(boot.markAuthResolved).toHaveBeenCalled();
  });

  it('has no OAuth return leg of its own: a code on the URL is left alone', async () => {
    const restore = setGlobal('location', { search: '?code=abc&state=xyz' });
    try {
      const boot = harness();
      await runWebSessionColdBoot(boot.options);
      // Not a fresh launch (the paint is skipped), and no leg consumed the code.
      expect(boot.commitSession).not.toHaveBeenCalled();
      expect(laneOptions(boot.deviceLanes).sessionMode).toBe('account');
    } finally {
      restore();
    }
  });

  it('off the web, a probe that throws counts as online', async () => {
    const boot = harness({
      platform: {
        isWeb: () => false,
        probeNativeOffline: async () => {
          throw new Error('no NetInfo');
        },
      },
    });
    await runWebSessionColdBoot(boot.options);
    const lanes = laneOptions(boot.deviceLanes);
    expect(lanes.isOffline?.()).toBe(false);
    expect(lanes.platform).toEqual({ isWeb: false, isNative: true });
  });

  it.each([true, false])(
    'reveals public native UI early only on an explicit offline result (%s)',
    async (offline) => {
      let answer!: (lane: 'device' | 'oauth') => void;
      const registry = new Promise<'device' | 'oauth'>((resolve) => {
        answer = resolve;
      });
      const boot = harness({
        authStore: store(null),
        resolveSessionLane: () => registry,
        platform: { isWeb: () => false, probeNativeOffline: async () => offline },
      });
      const done = runWebSessionColdBoot(boot.options);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(boot.markAuthResolved).toHaveBeenCalledTimes(offline ? 1 : 0);
      expect(boot.deviceLanes).not.toHaveBeenCalled();
      expect(boot.start).not.toHaveBeenCalled();
      expect(boot.setTokenReady).toHaveBeenLastCalledWith(false);
      answer('oauth');
      await done;
      expect(boot.setTokenReady).toHaveBeenLastCalledWith(true);
      expect(boot.deviceLanes).not.toHaveBeenCalled();
    },
  );
});
