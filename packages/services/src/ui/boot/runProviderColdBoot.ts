import { resolveApplicationSessionLane } from '../oauth/applicationSessionLane';
import { logger as loggerUtil, type OxyServices } from '@oxy.so/core';
import {
  runSessionColdBoot,
  runWebSessionColdBoot,
  type AuthStateStore,
  type IdentityBinding,
  type SessionMode,
} from '@oxy.so/core/session';
import type { SessionClient } from '@oxy.so/core/session';
import { createPlatformSharedDeviceCredentialStore } from '../session/sharedDeviceCredentialStore';
import { tryCompleteOAuthReturn } from '../utils/oauthReturn';
import { isWebBrowser } from '../utils/isWebBrowser';
import { isNetConnectivityOnline } from '../utils/netConnectivity';
import type { CommitInput } from '../context/oxyContextTypes';

/**
 * HARD overall deadline (ms) for the whole `runSessionColdBoot` step chain; see
 * `runWebSessionColdBoot` in `@oxy.so/core/session`, which owns the boot.
 */
export const COLD_BOOT_OVERALL_DEADLINE_MS = 12_000;

/**
 * Timeout (ms) for the best-effort native connectivity probe. Kept tight so the
 * probe never itself adds meaningful latency to a healthy boot — an unknown
 * result within this window is treated as "online".
 */
const OFFLINE_PROBE_TIMEOUT_MS = 500;

/**
 * The native half of the boot's connectivity probe: races `NetInfo.fetch()`
 * against {@link OFFLINE_PROBE_TIMEOUT_MS}. `true` ONLY on an EXPLICIT
 * disconnected verdict; a timeout or an unknown state is "online". A missing
 * NetInfo rejects, which the boot also reads as "online".
 */
async function probeNetInfoOffline(): Promise<boolean> {
  const NetInfo = await import('@react-native-community/netinfo');
  const state = await Promise.race([
    NetInfo.default.fetch(),
    new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), OFFLINE_PROBE_TIMEOUT_MS);
    }),
  ]);
  // `null` ⇒ the probe timed out (unknown → assume online). Only an explicit
  // disconnected verdict disables the network steps (the same rule as the
  // online signal: `isConnected`, never the reachability probe).
  return state !== null && !isNetConnectivityOnline(state);
}

export interface RunProviderColdBootOptions {
  oxyServices: OxyServices;
  authStore: AuthStateStore;
  clientId?: string;
  authRedirectUri?: string;
  /**
   * Who owns the session this boot resolves. `'account'` (the default) is the
   * device's active account — every ordinary Oxy app. `'identity'` binds the
   * boot to the owner of this device's PRIMARY identity key and REQUIRES
   * {@link identity}; it also disables the web OAuth return leg below, which
   * commits whatever account the IdP hands back.
   */
  sessionMode?: SessionMode;
  /** The identity binding required by `sessionMode: 'identity'`. */
  identity?: IdentityBinding;
  /**
   * `false` keeps the device-wide shared credential slot out of this boot (no
   * adopt, no publish): the provider was given a platform's own store
   * (`OxyProviderProps.authStateStore`). Default `true`.
   */
  useSharedDeviceCredential?: boolean;
  sessionClient: SessionClient;
  /** Provider-owned fresh classifier, also used by explicit action recovery. */
  resolveSessionLane?: () => Promise<'device' | 'oauth'>;
  /** Identity pin work may run only after a fresh device classification. */
  onClassified?: (lane: 'device' | 'oauth') => void | Promise<void>;
  beforeDeviceBoot?: () => Promise<void>;
  afterDeviceBoot?: () => Promise<void>;
  syncDeviceCredentialToHost: () => Promise<void>;
  commitSession: (
    input: CommitInput,
    options: { activate: boolean; oauth?: boolean },
  ) => Promise<void>;
  markAuthResolved: () => void;
  setTokenReady: (ready: boolean) => void;
  /**
   * Show the session saved on this device before any network: the account from
   * its cached profile, auth resolved. Resolves `true` when it did, `false` when
   * the device holds nothing a first paint can use (then the boot runs as a
   * first boot). Never consulted in `sessionMode: 'identity'` or with an OAuth
   * return on the URL.
   */
  paintCachedSession?: () => Promise<boolean>;
  /**
   * The server ended the painted session: the registry now classifies the app
   * as OAuth-only, or the mint answered this holder `invalid_device_secret` /
   * `no_active_session` and no recovery lane restored one. Sign out now.
   */
  onCachedSessionRejected?: () => Promise<void>;
  /**
   * The painted session could not be checked yet (offline, the registry or the
   * mint unreachable). It stays on screen; call `retry` later to ask again.
   */
  onCachedSessionUnconfirmed?: (retry: () => Promise<void>) => void;
}

/**
 * Device-first cold boot for `@oxy.so/services` providers: core's
 * `runWebSessionColdBoot` (the order, the deadlines, the verdicts) with this
 * package's platform parts — the registry classifier, the native connectivity
 * probe, the shared device credential slot and the OAuth return leg.
 *
 * The boot NEVER navigates the top-level window; the OAuth return leg only
 * consumes a code that is already in the address bar (#691 phase 7b).
 */
export function runProviderColdBoot(opts: RunProviderColdBootOptions): Promise<void> {
  const { oxyServices, clientId, authRedirectUri, commitSession } = opts;
  return runWebSessionColdBoot({
    ...opts,
    resolveSessionLane: () =>
      opts.resolveSessionLane?.() ?? resolveApplicationSessionLane(oxyServices, clientId),
    overallDeadlineMs: COLD_BOOT_OVERALL_DEADLINE_MS,
    platform: {
      isWeb: isWebBrowser,
      probeNativeOffline: probeNetInfoOffline,
      completeOAuthReturn: () =>
        tryCompleteOAuthReturn({
          oxyServices,
          clientId,
          authRedirectUri,
          commitSession: (input) => commitSession(input, { activate: true, oauth: true }),
        }),
      sharedDeviceCredential: createPlatformSharedDeviceCredentialStore,
      runSessionColdBoot,
      logger: loggerUtil,
    },
  });
}
