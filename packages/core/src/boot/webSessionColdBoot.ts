/**
 * The provider cold boot: the order in which an app's session is restored on
 * launch, around {@link runSessionColdBoot}'s device lanes.
 *
 * `@oxy.so/services`' `OxyProvider` runs it with its platform parts injected
 * (the native connectivity probe, the shared device credential slot, the OAuth
 * return leg); the React-free web session runs it with the web defaults. The
 * order, the deadlines and the verdict handling live here once.
 */

import type { DeviceSessionState } from '@oxy.so/contracts';
import type { OxyServices } from '../OxyServices';
import { logger as coreLogger, isDev, type Logger } from '../logger';
import { resolveApplicationSessionLane } from '../session/applicationSessionLane';
import type { AuthStateStore } from '../session/authStateStore';
import type { IdentityBinding } from '../session/identitySession';
import type { SessionClient } from '../session/SessionClient';
import type { SharedDeviceCredentialStore } from '../session/sharedDeviceCredential';
import { isWebBrowser } from '../utils/platform';
import { runSessionColdBoot, type SessionMode } from './sessionColdBoot';

/** How long a first boot waits for the post-boot session handoff (ms). */
const SESSION_HANDOFF_DEADLINE_MS = 6000;

/**
 * HARD overall deadline (ms) for the whole `runSessionColdBoot` step chain.
 *
 * Bounds time-to-route: routing gates on auth resolving, which happens when the
 * cold boot finishes, so a network step that never settles (a black-hole network
 * that neither connects nor rejects) would otherwise hang routing indefinitely.
 * 12s comfortably exceeds the healthy worst case of the sequential,
 * single-attempt, 5s-capped network steps, so it is INERT on healthy loads and
 * only trips on a pathological network. Offline devices short-circuit far
 * sooner via the connectivity hint.
 */
const COLD_BOOT_OVERALL_DEADLINE_MS = 12_000;

/** The lane the application registry puts this app in. */
export type SessionLane = 'device' | 'oauth';

/** A session the device lanes resolved, handed to the host to commit. */
export interface SessionColdBootCommitInput {
  sessionId: string;
  accessToken?: string;
  userId?: string;
  /** State returned with a device-token mint, avoiding an immediate REST reread. */
  deviceState?: DeviceSessionState;
}

/** The logger the boot reports to; core's own by default. */
export type SessionColdBootLogger = Pick<Logger, 'warn' | 'debug' | 'error'>;

/**
 * The platform parts of the boot. Every member is optional: the defaults are
 * the web's (`navigator.onLine`, the address bar, no shared slot, no OAuth
 * return leg).
 */
export interface SessionColdBootPlatform {
  /** Whether this runtime is a web browser. Default: core's `isWebBrowser()`. */
  isWeb?: () => boolean;
  /**
   * Off the web: resolves `true` only on an EXPLICIT disconnected verdict. Every
   * ambiguous outcome (unknown, a timeout, no probe) must resolve `false`, so a
   * flaky probe can never skip a real sign-in. It may reject; that counts as
   * online. Default: always online.
   */
  probeNativeOffline?: () => Promise<boolean>;
  /** Whether the address bar carries an OAuth return (`?code=` or `?error=`). */
  hasOAuthReturn?: () => boolean;
  /**
   * The redirect transport's RETURN leg: consume a code (or a stale OAuth error)
   * already on the URL, commit its session, and resolve `true` when it signed
   * in. It never begins a navigation. Default: there is none.
   */
  completeOAuthReturn?: () => Promise<boolean>;
  /** The device-wide shared credential slot (native). Default: none. */
  sharedDeviceCredential?: () => SharedDeviceCredentialStore | null | undefined;
  /** The device lanes. Default: {@link runSessionColdBoot}. */
  runSessionColdBoot?: typeof runSessionColdBoot;
  /** Default: core's logger. */
  logger?: SessionColdBootLogger;
}

export interface RunWebSessionColdBootOptions {
  oxyServices: OxyServices;
  authStore: AuthStateStore;
  /** The app's registered client id, which the registry classifies. */
  clientId?: string | null;
  /**
   * The registry classification of this app. Classification precedes every USE
   * of a local secret, the shared credential and the identity key; unavailable
   * registry metadata fails closed on a first boot, including offline. Default:
   * `resolveApplicationSessionLane(oxyServices, clientId)`.
   */
  resolveSessionLane?: () => Promise<SessionLane>;
  /**
   * Who owns the session this boot resolves. `'account'` (the default) is the
   * device's active account — every ordinary Oxy app. `'identity'` binds the
   * boot to the owner of this device's PRIMARY identity key and REQUIRES
   * {@link identity}; it also disables the OAuth return leg, which commits
   * whatever account the IdP hands back.
   */
  sessionMode?: SessionMode;
  /** The identity binding required by `sessionMode: 'identity'`. */
  identity?: IdentityBinding;
  /**
   * `false` keeps the device-wide shared credential slot out of this boot (no
   * adopt, no publish). Default `true`.
   */
  useSharedDeviceCredential?: boolean;
  sessionClient: Pick<SessionClient, 'start'>;
  /** Identity pin work may run only after a fresh device classification. */
  onClassified?: (lane: SessionLane) => void | Promise<void>;
  beforeDeviceBoot?: () => Promise<void>;
  afterDeviceBoot?: () => Promise<void>;
  syncDeviceCredentialToHost: () => Promise<void>;
  commitSession: (
    input: SessionColdBootCommitInput,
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
  /** Overall deadline of the device lanes (ms). Default 12s. */
  overallDeadlineMs?: number;
  /** The platform parts; see {@link SessionColdBootPlatform}. */
  platform?: SessionColdBootPlatform;
}

/** The platform parts with every default filled in. */
interface ResolvedPlatform {
  isWeb: () => boolean;
  probeNativeOffline?: () => Promise<boolean>;
  hasOAuthReturn: () => boolean;
  completeOAuthReturn: () => Promise<boolean>;
  sharedDeviceCredential: () => SharedDeviceCredentialStore | null | undefined;
  runSessionColdBoot: typeof runSessionColdBoot;
  logger: SessionColdBootLogger;
}

function resolvePlatform(platform: SessionColdBootPlatform | undefined): ResolvedPlatform {
  return {
    isWeb: platform?.isWeb ?? isWebBrowser,
    probeNativeOffline: platform?.probeNativeOffline,
    hasOAuthReturn: platform?.hasOAuthReturn ?? hasOAuthReturnOnUrl,
    completeOAuthReturn: platform?.completeOAuthReturn ?? (async () => false),
    sharedDeviceCredential: platform?.sharedDeviceCredential ?? (() => undefined),
    runSessionColdBoot: platform?.runSessionColdBoot ?? runSessionColdBoot,
    logger: platform?.logger ?? coreLogger,
  };
}

/**
 * Whether the URL carries an OAuth return (`?code=` or `?error=`) for the return
 * leg to consume. Reads the address bar only.
 */
function hasOAuthReturnOnUrl(): boolean {
  const search = (globalThis as { location?: { search?: string } }).location?.search;
  if (!search) return false;
  const params = new URLSearchParams(search);
  return params.has('code') || params.has('error');
}

/**
 * Whether this origin's own store holds anything a web boot could restore from:
 * a warm access token to plant or a device secret to mint with. A presence
 * check only — nothing read here is used, sent or synced before the
 * classification allows it.
 */
async function hasRestorableState(store: AuthStateStore): Promise<boolean> {
  const persisted = await store.load();
  return Boolean(persisted?.accessToken || persisted?.deviceSecret);
}

async function hasDeviceCredential(store: AuthStateStore): Promise<boolean> {
  const persisted = await store.load();
  return Boolean(persisted?.deviceId && persisted?.deviceSecret);
}

/**
 * Best-effort, FAST connectivity probe run once before the device lanes.
 *
 * Returns `true` ONLY on an EXPLICIT disconnected verdict; every ambiguous
 * outcome resolves to `false` (assume online) so a flaky probe can never falsely
 * skip a real sign-in. Never rejects. On web it reads `navigator.onLine`;
 * elsewhere it asks the platform's probe.
 */
async function detectOfflineHint(platform: ResolvedPlatform): Promise<boolean> {
  try {
    if (platform.isWeb()) {
      const online = (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine;
      // Only an explicit `false` is an offline verdict; `undefined` ⇒ assume online.
      return online === false;
    }
    return (await platform.probeNativeOffline?.()) === true;
  } catch {
    // The probe threw — never block sign-in on a probe failure.
    return false;
  }
}

type Boot = RunWebSessionColdBootOptions & { platform: ResolvedPlatform };

/** Starts the fresh classification; a rejection is observed, not swallowed. */
function startClassification(opts: Boot): Promise<SessionLane> {
  const classification = (async () =>
    opts.resolveSessionLane?.() ??
    resolveApplicationSessionLane(opts.oxyServices, opts.clientId))();
  // Observed so a rejection that lands before it is awaited is not reported as
  // unhandled; every caller still awaits it and sees the rejection.
  classification.catch(() => undefined);
  return classification;
}

/** What the device lanes made of this holder: a session, a verdict against it, or no answer. */
type DeviceRestoreOutcome = 'session' | 'rejected' | 'unreachable';

/**
 * The device lanes of the boot (`runSessionColdBoot`), for a first boot or for
 * the background check of a painted one.
 *
 * A first boot (`painted: false`) is on the critical path: its committed
 * session resolves auth, bounded by the handoff deadline. A painted boot already
 * resolved auth from the cache, so nothing waits on the handoff and the
 * pure-local warm token is skipped: the check needs the mint's verdict, which a
 * still-valid token cannot give.
 */
async function restoreDeviceSession(opts: Boot, painted: boolean): Promise<DeviceRestoreOutcome> {
  const {
    oxyServices,
    authStore,
    sessionMode = 'account',
    identity,
    sessionClient,
    syncDeviceCredentialToHost,
    commitSession,
    markAuthResolved,
    platform,
  } = opts;
  const { logger } = platform;
  const overallDeadlineMs = opts.overallDeadlineMs ?? COLD_BOOT_OVERALL_DEADLINE_MS;

  await opts.beforeDeviceBoot?.();

  // Best-effort connectivity probe up front: an EXPLICIT offline verdict skips
  // the two doomed network steps so routing settles immediately instead of
  // burning the overall deadline on a mint that cannot succeed. Any ambiguity
  // resolves to "online" — the network steps still run.
  const offline = await detectOfflineHint(platform);

  let outcome: DeviceRestoreOutcome = 'unreachable';
  let holderRejected = false;
  const isWeb = platform.isWeb();
  await platform.runSessionColdBoot({
    oxy: oxyServices,
    store: authStore,
    platform: { isWeb, isNative: !isWeb },
    sessionMode,
    identity,
    // The device-wide shared credential slot, enabling the `shared-device-adopt`
    // lane: a newly installed official app joins this device's existing session
    // instead of falling back to signing a challenge with the Commons identity
    // key. None on web, where each origin is its own device by design; the lane
    // is also skipped outright in `sessionMode: 'identity'`. Off when the host
    // keeps its credential in a store of its own.
    sharedDeviceCredential:
      opts.useSharedDeviceCredential === false
        ? undefined
        : (platform.sharedDeviceCredential() ?? undefined),
    overallDeadlineMs,
    isOffline: () => offline,
    requireServerVerdict: painted,
    onHolderRejected: () => {
      holderRejected = true;
    },
    onStepDeadline: (stepId) => {
      logger.warn(
        `Cold-boot step "${stepId}" exceeded the ${overallDeadlineMs}ms overall deadline — abandoned; routing proceeds signed-out`,
        { component: 'runProviderColdBoot', method: 'onStepDeadline' },
      );
    },
    onSession: async (session) => {
      outcome = 'session';
      // Mint already persisted `{deviceId, deviceSecret}` to the store; sync the
      // in-memory SessionClient host so sockets + tab-focus re-mint can use it.
      await syncDeviceCredentialToHost();
      const handoff = commitSession(
        {
          sessionId: session.sessionId,
          accessToken: session.accessToken,
          userId: session.userId,
          deviceState: session.state,
        },
        { activate: false },
      );
      if (painted) {
        // The account is already on screen; the commit refreshes its profile.
        await handoff;
        return;
      }
      let handoffDeadlineId: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        handoff,
        new Promise<void>((resolve) => {
          handoffDeadlineId = setTimeout(resolve, SESSION_HANDOFF_DEADLINE_MS);
        }),
      ]).finally(() => {
        if (handoffDeadlineId !== undefined) {
          clearTimeout(handoffDeadlineId);
        }
      });
      markAuthResolved();
    },
    onSignedOut: async () => {
      outcome = holderRejected ? 'rejected' : 'unreachable';
      await syncDeviceCredentialToHost();
      // A painted session is the caller's to end or keep (see verifyCachedSession).
      if (painted) return;
      if (await hasDeviceCredential(authStore)) {
        try {
          await sessionClient.start();
        } catch (socketError) {
          if (isDev()) {
            logger.debug(
              'Device socket start failed (non-fatal)',
              { component: 'runProviderColdBoot' },
              socketError,
            );
          }
        }
      }
      markAuthResolved();
    },
    onStepError: (id, error) => {
      if (isDev()) {
        logger.debug(
          `Cold-boot step "${id}" errored (non-fatal, falling through)`,
          { component: 'runProviderColdBoot' },
          error,
        );
      }
    },
  });
  await opts.afterDeviceBoot?.();
  return outcome;
}

/**
 * The background check of a painted session: the registry's classification and
 * a mint with this holder's own credential (whose commit refreshes the profile).
 * Each is asked until the server answers it. A verdict against the session
 * signs out at that moment; no answer keeps the cached session on screen and
 * hands the caller a retry.
 */
async function verifyCachedSession(
  opts: Boot,
  verified: { lane: boolean; session: boolean },
  classification: Promise<SessionLane>,
): Promise<void> {
  if (!verified.lane) {
    let lane: SessionLane | null = null;
    try {
      lane = await classification;
    } catch {
      // The registry could not be asked (offline, timeout, 5xx). That is no
      // verdict on this app: the cached `device` classification stands until it
      // answers.
    }
    if (lane === 'oauth') {
      await opts.onCachedSessionRejected?.();
      return;
    }
    verified.lane = lane === 'device';
  }
  if (!verified.session) {
    const outcome = await restoreDeviceSession(opts, true);
    if (outcome === 'rejected') {
      await opts.onCachedSessionRejected?.();
      return;
    }
    verified.session = outcome === 'session';
  }
  if (!verified.lane || !verified.session) {
    opts.onCachedSessionUnconfirmed?.(() =>
      verifyCachedSession(
        opts,
        verified,
        verified.lane ? Promise.resolve('device') : startClassification(opts),
      ),
    );
  }
}

/**
 * Device-first cold boot of an app's session.
 *
 * A returning session saved on this device (account mode, the app last
 * classified `device`, its profile cached) paints first, with no network, and
 * is then checked in the background — see `paintCachedSession`. Otherwise, a
 * first boot:
 *
 * Ordered pipeline:
 * 1. Complete an OAuth authorization-code return already on the URL (web)
 * 2. `runSessionColdBoot` — device-secret mint (+ the native Commons-proof lane,
 *    or the primary-identity-key lane in `sessionMode: 'identity'`)
 *
 * Step 1 is ACCOUNT-MODE ONLY: it commits whichever account the IdP resolves,
 * which for an identity-bound client is somebody else's account by construction.
 * In `'identity'` mode the boot is exactly step 2.
 *
 * The boot NEVER navigates the top-level window. There is no automatic
 * `prompt=none` bounce to the IdP: a web origin with no local device credential
 * resolves SIGNED OUT and waits for the user's next explicit "Continue with
 * Oxy", which opens a popup from a real gesture (#691 phase 7b). Step 1 is not a
 * navigation — it only consumes a code that is already in the address bar.
 */
export async function runWebSessionColdBoot(options: RunWebSessionColdBootOptions): Promise<void> {
  const opts: Boot = { ...options, platform: resolvePlatform(options.platform) };
  const { authStore, sessionMode = 'account', markAuthResolved, setTokenReady, platform } = opts;

  const identityBound = sessionMode === 'identity';

  setTokenReady(false);

  try {
    // Classification precedes every USE of a local secret, the shared credential
    // and the identity key. Unavailable registry metadata fails closed on a first
    // boot, including offline. It starts now, before anything else, so its round
    // trip overlaps the local work below.
    const classification = startClassification(opts);

    // A returning session saved on this device paints at once from the cache:
    // the account, its cached content, auth resolved, no network on the way.
    // The classification and the session are then checked in the background,
    // and a verdict against either signs out at that moment. Identity-bound
    // clients and OAuth returns keep the path below.
    const freshLaunch = !identityBound && !platform.hasOAuthReturn();
    if (freshLaunch && (await opts.paintCachedSession?.())) {
      await verifyCachedSession(opts, { lane: false, session: false }, classification);
      return;
    }

    // An offline phone with no cached account to paint can show the signed-out UI while
    // the registry is unreachable. If connectivity returns during the request, the normal
    // classification and restore still finish. A slow connectivity probe never delays an answer.
    if (freshLaunch && !platform.isWeb() && platform.probeNativeOffline) {
      const offlineBeforeClassification = await Promise.race([
        classification.then(() => false),
        detectOfflineHint(platform),
      ]);
      if (offlineBeforeClassification) markAuthResolved();
    }

    // The verdict decides HOW a session is restored, never WHETHER there is one.
    // A web origin with nothing to restore and no OAuth return on the URL ends
    // signed out on either lane, so routing need not wait a network round trip
    // for an answer that cannot change the outcome. The classification still
    // completes below and still gates every later sign-in.
    if (freshLaunch && platform.isWeb()) {
      if (!(await hasRestorableState(authStore))) {
        markAuthResolved();
        const lane = await classification;
        await opts.onClassified?.(lane);
        if (lane === 'oauth') setTokenReady(true);
        return;
      }
    }

    const lane = await classification;
    await opts.onClassified?.(lane);
    if (identityBound && lane !== 'device') return;
    // The redirect transport's RETURN leg. An app reaches it whenever the browser
    // BLOCKED the sign-in popup and the sign-in fell back to a full-page redirect,
    // so it is load-bearing even though nothing here ever starts a redirect. It
    // consumes a code (or a stale OAuth `error`) already in the address bar and
    // rewrites the URL via `history.replaceState`; it never begins a navigation.
    const oauthCompleted = identityBound ? false : await platform.completeOAuthReturn();
    if (oauthCompleted) {
      setTokenReady(true);
      markAuthResolved();
      return;
    }

    if (lane === 'oauth') {
      setTokenReady(true);
      return;
    }

    await restoreDeviceSession(opts, false);
  } catch (error) {
    if (isDev()) {
      platform.logger.error(
        'Cold boot error',
        error instanceof Error ? error : new Error(String(error)),
        { component: 'runProviderColdBoot' },
      );
    }
  } finally {
    markAuthResolved();
  }
}
