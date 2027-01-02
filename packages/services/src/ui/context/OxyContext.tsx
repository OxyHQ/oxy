import { hasKnownSubjectMismatch, useKnownBearerSubject } from '../hooks/useKnownBearerSubject';
import { installNativeAssetFiles } from '../utils/nativeAssetFiles';
import {
  startNativeOAuthSignIn,
  type StartNativeOAuthSignInOptions,
} from '../oauth/nativeAuthTransport';
import {
  clearIsolatedOAuthSession,
  hasIsolatedOAuthSession,
  readIsolatedOAuthSession,
  setIsolatedOAuthSession,
} from './isolatedOAuthSession';
import type React from 'react';
import { DataProvider, environment } from '@oxy.so/bloom-data';
import { useAccountData } from '../data/accountData';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { OxyServices } from '@oxy.so/core';
import type { LoginSessionResult } from '@oxy.so/contracts';
import type { User, SessionLoginResponse } from '@oxy.so/core';
import type {
  AuthStateStore,
  PersistedAuthState,
  AccountDialogController,
  AccountDialogView,
} from '@oxy.so/core/session';
import {
  refreshDeviceSecretArm,
  establishIdentitySession,
  createAuthRefreshHandler,
  startTokenRefreshScheduler,
  createAccountDialogController,
  saveWebSessionAccountSummary,
} from '@oxy.so/core/session';
import { logger as loggerUtil } from '@oxy.so/core';
import {
  registerAccountDialogControls,
  notifyAccountDialogVisibility,
} from '../navigation/accountDialogManager';
import { redirectToAuthorize } from '../components/oauthNavigation';
import {
  startWebOAuthSignIn,
  type StartWebOAuthSignInOptions,
} from '../oauth/browserAuthTransport';
import type { WebOAuthSignInResult } from '../oauth/types';
import { openBridgeWindow, resolveBridgeOrigin, runBrowserBridge } from '../oauth/browserBridge';
import {
  beginSilentBridge,
  clearSilentBridgeSuppression,
  readSilentBridgeReturn,
  silentBridgeAllowed,
} from '../oauth/silentBridge';
import { createPlatformSharedDeviceCredentialStore } from '../session/sharedDeviceCredentialStore';
import {
  trackDeviceCredential,
  type CredentialTrackingAuthStateStore,
} from '../session/deviceCredentialTracker';
import {
  requestOAuthConsent,
  type OAuthConsentResult,
  type RequestOAuthConsentOptions,
} from '../oauth/explicitOAuthConsent';
import { isWebBrowser } from '../utils/isWebBrowser';
import { loadIdentityCrypto } from '../utils/identityCrypto';
import { resolveDeliveryPlatform } from '../utils/deliveryPlatform';
import { resolveSignInDevice } from '../utils/signInDevice';
import { runProviderColdBoot } from '../boot/runProviderColdBoot';
import { resolveApplicationSessionLane } from '../oauth/applicationSessionLane';
import { handleAuthError } from '../utils/errorHandlers';
import {
  hasPersistedSessionCredential,
  loadPersistedDeviceCredential,
} from '../utils/deviceCredential';
import { createTokenLossRecovery, TOKEN_RECOVERY_BACKOFF_MS } from '../session/tokenLossRecovery';
import { createCachedBootStore, type CachedBootStore } from '../session/cachedBoot';
import { bindActiveRuntime } from '../runtime/activeRuntime';
import { useEntryLink } from '../hooks/useEntryLink';
import { useLanguageManagement } from '../hooks/useLanguageManagement';
import { useSessionManagement } from '../hooks/useSessionManagement';
import { useAuthOperations, clearPersistedAuthSafe } from './hooks/useAuthOperations';
import { useDeviceManagement } from '../hooks/useDeviceManagement';
import {
  getStorageKeys,
  createMemoryStorage,
  createPlatformStorage,
  type StorageInterface,
} from '../utils/storageHelpers';
import type { RouteName } from '../navigation/routes';
import { showBottomSheet as globalShowBottomSheet } from '../navigation/bottomSheetManager';
import {
  presentDetached,
  topRouteSurface,
  type SurfaceInstance,
  type TrackedSurface,
} from '../navigation/surfaces';
import { useAvatarPicker } from '../hooks/useAvatarPicker';
import {
  createOxyRuntime,
  OxyRuntimeHandleProvider,
  useRuntimeSnapshot,
  type OxyRuntime,
  type SubjectTransition,
} from '../runtime';
import {
  createSessionClient,
  createIdentitySessionBinding,
  createPlatformAuthStateStore,
  IdentityBoundSessionError,
  useBackgroundSessionSync,
  type IdentitySessionBinding,
} from '../session';
import type { SetupSignInContext } from '../session/setupSignIn';
import type { OxyContextState, OxyRuntimeProviderProps, CommitInput } from './oxyContextTypes';
import { DEFAULT_SESSION_VALIDITY_MS } from './oxyContextHelpers';
import { useFollow } from '../hooks/useFollow';
import { commitDeviceSetAndResolve } from './commitSessionFlow';
import { clearSignInFlows, closeSignInFlows } from '../components/signIn/signInFlowStore';
import { useOxyAccountGraph } from './useOxyAccountGraph';
import { AppAssertionProvider } from '../appAssertion/AppAssertionContext';

export type { LogoutResult, OxyContextState, OxyRuntimeProviderProps } from './oxyContextTypes';

import {
  OxyRuntimeContext,
  OxyAuthActionsContext,
  type OxyAuthActionsContextState,
} from './oxyRuntimeContext';
export {
  useOxyAuthActions,
  useOxy,
  useOptionalOxy,
  OxyProviderMissingError,
} from './oxyRuntimeContext';

/**
 * The SDK's internal runtime provider — the session/account state machine that
 * backs `useOxy()`.
 *
 * This is NOT the component consumers mount. The one public composition root is
 * `OxyProvider` (`../components/OxyProvider`), which mounts this alongside the
 * device signals, Bloom's dialog/surface/toast hosts, safe areas, the gesture root
 * and the keyboard provider. Naming both of them `OxyProvider` (as this file
 * used to) made every error message, stack frame and doc reference ambiguous —
 * see ADR 0004.
 */
export const OxyRuntimeProvider: React.FC<OxyRuntimeProviderProps> = ({
  children,
  oxyServices: providedOxyServices,
  baseURL,
  authWebUrl,
  authRedirectUri,
  authorizeBaseUrl,
  storageKeyPrefix = 'oxy_session',
  clientId: clientIdProp,
  sessionMode = 'account',
  webAuthMode = 'popup',
  backgroundSession = false,
  legacyLanguageKeys,
  captureCampaignAttribution = false,
  platformStorage,
  authStateStore: providedAuthStateStore,
  onAuthStateChange,
  onError,
}) => {
  const oxyServicesRef = useRef<OxyServices | null>(null);
  if (!oxyServicesRef.current) {
    if (providedOxyServices) {
      oxyServicesRef.current = providedOxyServices;
    } else if (baseURL) {
      // `authWebUrl` now only points the OAuth "Sign in with Oxy" third-party
      // link builder at the central auth host; there is no cold-boot redirect.
      //
      // `enableCache: false`: React Query owns caching and dedup here. A second
      // response cache under it served stale data after an invalidate-refetch.
      oxyServicesRef.current = new OxyServices({
        baseURL,
        authWebUrl,
        authRedirectUri,
        enableCache: false,
      });
    } else {
      throw new Error('Either oxyServices or baseURL must be provided to OxyProvider');
    }
  }
  const oxyServices = oxyServicesRef.current;
  // Child passive effects may upload immediately on mount. Configure transport
  // during commit, before those effects, without mutating the client in render.
  useLayoutEffect(() => installNativeAssetFiles(oxyServices), [oxyServices]);

  // The device-first persisted auth-state store (per-origin device credential on
  // web; SecureStore session blob on native). Built ONCE per provider mount.
  // Tracked, so a sign-in press can tell SYNCHRONOUSLY whether this origin
  // holds a device credential (the browser bridge must open inside the press).
  //
  // A platform's setup client passes its own (`authStateStore`): then it is the
  // ONLY place a credential is written — the shared device slot and the
  // background credential below are off, so nothing reaches platform storage.
  const authStoreRef = useRef<CredentialTrackingAuthStateStore | null>(null);
  const ownsCredentialStorageRef = useRef(providedAuthStateStore === undefined);
  if (!authStoreRef.current) {
    authStoreRef.current = trackDeviceCredential(
      providedAuthStateStore ?? createPlatformAuthStateStore({ sessionMode }),
    );
  }
  const authStore: AuthStateStore = authStoreRef.current;
  const usesSharedDeviceCredential = ownsCredentialStorageRef.current;

  // Identity-bound session binding (`sessionMode: 'identity'`) — the platform pin
  // store plus the memoised pinned account id every lane below binds to. Built
  // ONCE per provider mount and ONLY in identity mode: an account-mode provider
  // never constructs one, so `identity` is `null` there and every branch keyed on
  // it collapses to today's behaviour.
  //
  // Like `oxyServices` / `baseURL`, `sessionMode` is mount-time configuration: it
  // is read once and a later change does not re-bind the provider. Latching it
  // this way also fails SAFE — a provider that started identity-bound can never
  // be downgraded mid-flight into following the device's active account.
  const identityRef = useRef<IdentitySessionBinding | null>(null);
  if (sessionMode === 'identity' && !identityRef.current) {
    identityRef.current = createIdentitySessionBinding();
  }
  const identity = identityRef.current;
  const isIdentityBound = identity !== null;

  const logger = useCallback((message: string, err?: unknown) => {
    if (__DEV__) {
      loggerUtil.warn(message, { component: 'OxyContext' }, err);
    }
  }, []);

  // Server-authoritative device session client. Built ONCE per `oxyServices`
  // instance. Device-scoped sockets connect with deviceId+deviceSecret when no
  // bearer is planted yet, so cross-origin apps sync via `session_state`.
  const runtimeRef = useRef<OxyRuntime | null>(null);
  const registeredLaneRef = useRef<{
    clientId: string | undefined;
    services: OxyServices;
    lane: 'device' | 'oauth' | null;
    /**
     * `lane` is this device's cached verdict, standing in until the registry
     * answers (a painted cold boot). A fresh lookup keeps it meanwhile.
     */
    provisional: boolean;
    pending: Promise<'device' | 'oauth'> | null;
  }>({
    clientId: clientIdProp,
    services: oxyServices,
    lane: null,
    provisional: false,
    pending: null,
  });
  if (
    registeredLaneRef.current.clientId !== clientIdProp ||
    registeredLaneRef.current.services !== oxyServices
  ) {
    registeredLaneRef.current = {
      clientId: clientIdProp,
      services: oxyServices,
      lane: null,
      provisional: false,
      pending: null,
    };
  }
  const sessionClientPairRef = useRef<ReturnType<typeof createSessionClient> | null>(null);
  if (!sessionClientPairRef.current) {
    sessionClientPairRef.current = createSessionClient(
      oxyServices,
      (origin) => {
        if (runtimeRef.current && hasIsolatedOAuthSession(runtimeRef.current)) return;
        // Erase the DURABLE device credential only on a `request`-origin verdict
        // (a REST sign-out / revocation). A `push`-origin empty state is a socket
        // broadcast that may be a transient reconnect artifact — clearing the
        // credential on it would strand the user signed out with no way back, so
        // we clear only the local UI session and keep the credential (a dead one
        // re-mints to `no_active_session` and resolves signed-out on next boot).
        if (origin === 'request') {
          clearPersistedAuthSafe(authStore, logger);
        }
        void clearSessionStateRef.current().catch((clearError) => {
          logger('Failed to clear local state on remote sign-out', clearError);
        });
      },
      // `null` for every account-mode provider — identical to omitting the
      // option — and the pinned account id once an identity-bound provider has
      // resolved its pin. Read through the ref so the resolver stays stable for
      // the client's lifetime while still seeing later resolutions.
      () => identityRef.current?.getPinnedAccountId() ?? null,
      () =>
        registeredLaneRef.current.lane === 'device' &&
        (!runtimeRef.current || !hasIsolatedOAuthSession(runtimeRef.current)),
      async () => {
        if (identityRef.current || registeredLaneRef.current.lane !== 'device') return;
        if ((await authStore.setAutomaticIdentitySignInSuppressed?.(true)) === false)
          throw new Error('Failed to persist explicit sign-out intent');
      },
    );
  }
  const { client: sessionClient, host: sessionClientHost } = sessionClientPairRef.current;

  // ── The runtime ──────────────────────────────────────────────────────────
  // One owner for the session facts (ADR 0004), built ONCE and never rebuilt,
  // so the context value below can hand out a reference that never changes.
  //
  // Its three callbacks reach forward through refs because the collaborators
  // they need — the storage-backed teardown, the account-graph refresh — are
  // hooks declared after it. Latching the runtime here rather than after them
  // is deliberate: a runtime rebuilt mid-flight would drop its `SessionClient`
  // subscription and every subscriber with it.
  const clearSessionStateRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const subjectChangeRef = useRef<(transition: SubjectTransition) => void>(() => undefined);
  const reestablishRef = useRef<(binding: IdentitySessionBinding, revision: number) => void>(
    () => undefined,
  );

  if (!runtimeRef.current) {
    runtimeRef.current = createOxyRuntime({
      oxyServices,
      sessionClient,
      sessionClientHost,
      identity,
      onSubjectChange: (transition) => subjectChangeRef.current(transition),
      onDeviceEmpty: () => clearSessionStateRef.current(),
      onIdentityUnbound: (binding, revision) => reestablishRef.current(binding, revision),
      logger,
    });
  }
  const runtime = runtimeRef.current;

  // The account's `@oxy.so/bloom-data` store; the subject change below opens it.
  const currentSubject = useCallback(() => runtime.getSnapshot().account?.id ?? null, [runtime]);
  const accountData = useAccountData(currentSubject);

  const snapshot = useRuntimeSnapshot(runtime);
  const {
    account: user,
    sessions,
    activeSessionId,
    isLoading,
    tokenReady,
    hasAccessToken,
    authResolved,
  } = snapshot;
  const isAuthenticated = user !== null;
  const bearerSubject = useKnownBearerSubject(oxyServices);
  const subjectMismatch = hasKnownSubjectMismatch(user?.id, bearerSubject);
  const error = snapshot.error?.message ?? null;

  const [initialized, setInitialized] = useState(false);
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);
  const accountDialogOpenRef = useRef(false);

  // Code outside React (an action settling a write of the signed-in person)
  // reaches the runtime through `activeRuntime()`; it holds no copy of its own.
  useEffect(() => bindActiveRuntime(runtime), [runtime]);

  useEffect(() => runtime.start(), [runtime]);

  const storageKeys = useMemo(() => getStorageKeys(storageKeyPrefix), [storageKeyPrefix]);

  const clientId = useMemo(() => {
    const trimmed = clientIdProp?.trim();
    return trimmed ? trimmed : null;
  }, [clientIdProp]);

  // Local display/bookkeeping storage (language, cached boot). Distinct from
  // `authStore` (the durable credential blob). Exposed as an awaitable so a
  // persistence write is never dropped because it raced storage init.
  const storageRef = useRef<StorageInterface | null>(null);
  const [storage, setStorage] = useState<StorageInterface | null>(null);
  const buildStorageDeferred = () => {
    let resolve: (storage: StorageInterface) => void = () => undefined;
    const promise = new Promise<StorageInterface>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  };
  const storageReadyRef = useRef<ReturnType<typeof buildStorageDeferred> | null>(null);
  if (storageReadyRef.current === null) {
    storageReadyRef.current = buildStorageDeferred();
  }
  const storageReady = storageReadyRef.current;

  // What a returning session's first paint needs (the app's classification and
  // the account's profile), kept in the device storage.
  const cachedBoot = useMemo(
    () => (storage ? createCachedBootStore(storage, storageKeyPrefix) : null),
    [storage, storageKeyPrefix],
  );
  const cachedBootRef = useRef<CachedBootStore | null>(cachedBoot);
  cachedBootRef.current = cachedBoot;

  useEffect(() => {
    // `null` means the public provider owns initialization and has not resolved
    // it yet. `undefined` means this internal provider was mounted directly and
    // must create its own adapter (primarily tests/advanced composition).
    if (platformStorage === null) {
      return;
    }
    let mounted = true;
    const storagePromise = platformStorage
      ? Promise.resolve(platformStorage)
      : createPlatformStorage();
    storagePromise
      .then((storageInstance) => {
        storageRef.current = storageInstance;
        storageReady.resolve(storageInstance);
        if (mounted) {
          setStorage(storageInstance);
          runtime.setStorageReady(true);
        }
      })
      .catch((err) => {
        // Nothing persisted can be restored; the session still runs in memory.
        const memoryStorage = createMemoryStorage();
        if (mounted) {
          setStorage(memoryStorage);
          logger('Failed to initialize storage', err);
          onError?.({
            message: 'Failed to initialize storage',
            code: 'STORAGE_INIT_ERROR',
            status: 500,
          });
        }
      });
    return () => {
      mounted = false;
    };
  }, [logger, onError, platformStorage, runtime, storageReady]);

  const entryLink = useEntryLink({
    storage,
    storageKey: `${storageKeyPrefix}_campaign_attribution`,
    captureCampaign: captureCampaignAttribution,
    onError: logger,
  });
  const {
    currentLanguage,
    isLanguageReady,
    languages: currentLanguages,
    metadata: currentLanguageMetadata,
    languageName: currentLanguageName,
    nativeLanguageName: currentNativeLanguageName,
    setLanguage,
    setLanguages,
  } = useLanguageManagement({
    storage,
    languageKey: storageKeys.language,
    entryUrl: entryLink.url,
    entryLinkReady: entryLink.ready,
    legacyLanguageKeys,
    user,
    onError,
    logger,
  });

  const { switchSession, clearSessionState } = useSessionManagement({
    oxyServices,
    runtime,
    onAuthStateChange,
    onError,
    setAuthError: (message) => runtime.setError(message),
    logger,
  });

  clearSessionStateRef.current = clearSessionState;

  const onAuthStateChangeRef = useRef(onAuthStateChange);
  onAuthStateChangeRef.current = onAuthStateChange;

  // Flip the auth-resolution gate the moment a session commits or the boot
  // concludes signed out. Idempotent + monotonic, enforced by the runtime.
  const markAuthResolved = useCallback(() => {
    runtime.markAuthResolved();
  }, [runtime]);
  const markAuthResolvedRef = useRef(markAuthResolved);
  markAuthResolvedRef.current = markAuthResolved;

  const setTokenReady = useCallback(
    (ready: boolean) => {
      runtime.setTokenReady(ready);
    },
    [runtime],
  );

  // Re-establishment lane for an identity-bound provider whose pin is missing or
  // whose pinned account is no longer part of this device's session set (another
  // app signed it out, or the device was re-provisioned). Adopting whichever
  // account the device is currently switched to is exactly the drift
  // `sessionMode: 'identity'` exists to prevent, so the only correct answer is to
  // re-derive the session from the local identity key.
  //
  // Bounded on purpose: at most ONE attempt per applied device revision, and
  // never two concurrently — a repeated failure (locked keychain, offline, no
  // local identity) must never spin a sign-in loop against the server. Nothing
  // awaits it, so it can never deadlock against the projection that triggers it;
  // the `bootstrap()` below re-applies device state, whose notify re-runs the
  // projection with the pin now resolved.
  const identityEstablishRef = useRef<{ revision: number | null; inFlight: boolean }>({
    revision: null,
    inFlight: false,
  });

  const reestablishIdentitySession = useCallback(
    (binding: IdentitySessionBinding, revision: number): void => {
      const tracker = identityEstablishRef.current;
      if (tracker.inFlight || tracker.revision === revision) {
        return;
      }
      tracker.revision = revision;
      tracker.inFlight = true;
      void (async () => {
        const established = await establishIdentitySession({
          oxy: oxyServices,
          store: authStore,
          binding: binding.binding,
        });
        if (!established) {
          return;
        }
        // The verify wrote a fresh pin; adopt it before re-reading device state
        // so the notify that follows projects against the new binding.
        await binding.refreshPinnedAccountId();
        await sessionClient.bootstrap();
      })()
        .catch((establishError) => {
          logger('Failed to re-establish the identity-bound session', establishError);
        })
        .finally(() => {
          tracker.inFlight = false;
        });
    },
    [oxyServices, authStore, sessionClient, logger],
  );
  reestablishRef.current = reestablishIdentitySession;

  /**
   * Project the server-authoritative device state onto the runtime.
   *
   * The projection itself lives in the runtime; this is the awaitable handle
   * the commit/logout/reconnect paths already had. It is stable, because the
   * runtime is.
   */
  const syncFromClient = useCallback((): Promise<void> => runtime.reconcileFromClient(), [runtime]);
  const syncFromClientRef = useRef(syncFromClient);
  syncFromClientRef.current = syncFromClient;

  const syncDeviceCredentialToHost = useCallback(async (): Promise<void> => {
    const cred = await loadPersistedDeviceCredential(authStore);
    sessionClientHost.setDeviceCredential(cred);
  }, [authStore, sessionClientHost]);

  // Provider-owned classification: never accept a caller/button's trust verdict.
  // Recovery asks freshly; concurrent boot/recovery requests share one lookup.
  const resolveRegisteredLane = useCallback(async (): Promise<'device' | 'oauth'> => {
    const selected = registeredLaneRef.current;
    if (selected.clientId !== clientIdProp || selected.services !== oxyServices)
      throw new Error('Provider classification was superseded');
    if (selected.pending) return selected.pending;
    if (!selected.provisional) selected.lane = null;
    const pending = (async () => {
      const lane = await resolveApplicationSessionLane(oxyServices, clientIdProp);
      if (registeredLaneRef.current !== selected)
        throw new Error('Provider classification was superseded');
      if (clientIdProp) void cachedBootRef.current?.saveLane(clientIdProp, lane);
      if (selected.provisional) {
        // The registry has answered: its verdict replaces the cached one now.
        selected.provisional = false;
        selected.lane = lane;
      }
      if (lane === 'oauth' && !hasIsolatedOAuthSession(runtime)) {
        sessionClient.resetLocalState();
        sessionClientHost.setDeviceCredential(null);
        await clearSessionStateRef.current();
      }
      if (registeredLaneRef.current !== selected)
        throw new Error('Provider classification was superseded');
      selected.lane = lane;
      return lane;
    })();
    selected.pending = pending;
    try {
      return await pending;
    } finally {
      if (selected.pending === pending) selected.pending = null;
    }
  }, [oxyServices, clientIdProp, runtime, sessionClient, sessionClientHost]);

  const ensureDeviceSessionLane = useCallback((): void | Promise<void> => {
    if (
      registeredLaneRef.current.clientId !== clientIdProp ||
      registeredLaneRef.current.services !== oxyServices
    ) {
      throw new Error('Provider classification was superseded');
    }
    if (registeredLaneRef.current.lane === 'oauth' || hasIsolatedOAuthSession(runtime)) {
      throw new Error('This application requires explicit OAuth sign-in');
    }
    if (registeredLaneRef.current.lane === 'device') return;
    return resolveRegisteredLane().then((lane) => {
      if (
        registeredLaneRef.current.clientId !== clientIdProp ||
        registeredLaneRef.current.services !== oxyServices
      ) {
        throw new Error('Provider classification was superseded');
      }
      if (lane !== 'device' || hasIsolatedOAuthSession(runtime)) {
        throw new Error('This application requires explicit OAuth sign-in');
      }
    });
  }, [resolveRegisteredLane, runtime, clientIdProp, oxyServices]);

  const { signIn, logout, logoutAll, deleteAccount } = useAuthOperations({
    ensureDeviceSessionLane,
    oxyServices,
    store: authStore,
    storage,
    runtime,
    clearSessionState,
    switchSession,
    sessionClient,
    syncFromClient,
    onAuthStateChange,
    onError,
    logger,
    ...(identity
      ? {
          identityBinding: identity.binding,
          refreshPinnedAccountId: () => identity.refreshPinnedAccountId(),
        }
      : {}),
  });

  // "That wasn't me": repudiating a flagged sign-in IS revoking the device
  // session that just committed — the same server-authoritative
  // `sessionClient.signOut(...)` path `logout` uses, which also clears the
  // persisted device credential + local state when no sibling account remains.
  // No dedicated "report suspicious" API endpoint exists (or is needed).
  const revokeSuspiciousSignIn = useCallback(async (): Promise<void> => {
    await logout();
  }, [logout]);

  const clearAllAccountData = useCallback(async (): Promise<void> => {
    // The account's records, in memory and on this device.
    await accountData.forget(currentSubject());
    await clearSessionState();
    // Explicit FULL wipe: also drop the persisted device credential so a reload
    // finds nothing to restore.
    await authStore.clear();
    oxyServices.cache.clear();
  }, [accountData, currentSubject, clearSessionState, authStore, oxyServices]);

  const { getDeviceSessions, logoutAllDeviceSessions, updateDeviceName } = useDeviceManagement({
    oxyServices,
    activeSessionId,
    onError,
    clearSessionState,
    logger,
  });

  // Token-change side effects. HttpService clears the bearer and emits `null`
  // when a request draws a 401 its refresh could not answer — which happens on a
  // transient failure (network, a cooling-down or rate-limited mint) as well as
  // on a real revocation. A signed-in user is therefore NOT signed out on the
  // spot: `tokenLossRecovery` keeps the session while the durable device
  // credential survives and re-mints it, the way a relaunch would, and signs out
  // only once the refresh handler has dropped that credential on a definitive
  // server verdict (OxyHQ/Mention#1140). Until a token is back, `tokenReady` is
  // false, so private queries wait instead of 401-ing.
  const clearingInvalidTokenRef = useRef(false);
  useEffect(() => {
    const signOutLocally = async (): Promise<void> => {
      if (clearingInvalidTokenRef.current) {
        return;
      }
      clearingInvalidTokenRef.current = true;
      try {
        await clearSessionStateRef.current();
        // A platform's setup client (`authStateStore`) handed its credential to
        // the platform and keeps none, so once its session is over it holds no
        // device either: the device's state and directory go with the session.
        // Kept, the directory went on listing the account the setup had just
        // lost, and the sign-in offered it as "Choose an account" — a device
        // picker on a screen that is not a device's (OxyOS's login screen lists
        // its own accounts) and that could only start the same sign-in again.
        if (!usesSharedDeviceCredential) {
          sessionClient.resetLocalState();
          sessionClientHost.setDeviceCredential(null);
        }
      } catch (clearError) {
        logger('Failed to clear invalidated auth session', clearError);
      } finally {
        clearingInvalidTokenRef.current = false;
        if (runtime.getSnapshot().authResolved) {
          runtime.setTokenReady(true);
        }
      }
    };
    const recovery = createTokenLossRecovery({
      remint: () => oxyServices.http.refreshAccessToken('preflight'),
      hasDeviceCredential: () =>
        registeredLaneRef.current.lane !== 'device' || hasIsolatedOAuthSession(runtime)
          ? Promise.resolve(false)
          : hasPersistedSessionCredential(authStore),
      hasKeyedRecovery: async () => {
        if (registeredLaneRef.current.lane !== 'device' || hasIsolatedOAuthSession(runtime))
          return false;
        if (Platform.OS === 'web') {
          return false;
        }
        try {
          // The same keys the refresh handler's second arm signs with: the
          // identity-bound client's own key, or the cross-app shared identity.
          const { KeyManager } = await loadIdentityCrypto();
          return identity ? await KeyManager.hasIdentity() : await KeyManager.hasSharedIdentity();
        } catch {
          return false;
        }
      },
      isSignedIn: () => runtime.getSnapshot().account !== null,
      hasToken: () => Boolean(oxyServices.session.accessToken),
      signOutLocally,
    });
    const handleTokenChange = (accessToken: string | null) => {
      runtime.setHasAccessToken(Boolean(accessToken));
      if (accessToken) {
        runtime.setTokenReady(true);
        if (sessionClient.getState()?.accounts.length) {
          void syncFromClientRef.current();
        }
        return;
      }
      if (runtime.getSnapshot().account !== null) {
        runtime.setTokenReady(false);
        recovery.start();
        return;
      }
      if (runtime.getSnapshot().authResolved) {
        runtime.setTokenReady(true);
      }
    };
    handleTokenChange(oxyServices.session.accessToken);
    const unsubscribe = oxyServices.session.onChange(handleTokenChange);
    return () => {
      unsubscribe();
      recovery.dispose();
    };
  }, [
    logger,
    oxyServices,
    runtime,
    sessionClient,
    sessionClientHost,
    authStore,
    identity,
    usesSharedDeviceCredential,
  ]);

  // Unified in-session refresh (SDK-owned; every RP inherits it). Installs the
  // ONE core refresh handler (re-mint from the persisted zero-cookie device
  // credential via `POST /session/device/token`) plus the proactive scheduler
  // that refreshes ~60s before expiry and on tab-focus. Replaces the deleted
  // services-local `inSessionTokenRefresh` module.
  // An identity binding turns every re-mint pinned: it targets the pinned
  // account instead of the device's active one, and its recovery arm becomes the
  // PRIMARY-key identity sign-in rather than the cross-app shared keychain.
  useEffect(() => {
    let disposed = false;
    const refresh = createAuthRefreshHandler({
      oxy: oxyServices,
      store: authStore,
      isCurrent: () =>
        !disposed &&
        registeredLaneRef.current.lane === 'device' &&
        !hasIsolatedOAuthSession(runtime),
      ...(identity ? { identity: identity.binding } : {}),
      ...(!identity && !isWebBrowser()
        ? {
            allowCommonsIdentityFallback: false,
            sharedDeviceCredential: usesSharedDeviceCredential
              ? (createPlatformSharedDeviceCredentialStore() ?? undefined)
              : undefined,
          }
        : {}),
    });
    oxyServices.http.setAuthRefreshHandler((reason) =>
      registeredLaneRef.current.lane !== 'device' || hasIsolatedOAuthSession(runtime)
        ? Promise.resolve(null)
        : refresh(reason),
    );
    const scheduler = startTokenRefreshScheduler(oxyServices);
    return () => {
      disposed = true;
      scheduler.dispose();
      oxyServices.http.setAuthRefreshHandler(null);
    };
  }, [oxyServices, authStore, identity, runtime, usesSharedDeviceCredential]);

  // ── Session commit funnel ────────────────────────────────────────────────
  // The single place a session becomes committed: plant tokens, persist the
  // zero-cookie device credential (`deviceId` + `deviceSecret`), register the
  // account into the server-authoritative device set, and hydrate the full user.
  // Used by the QR device flow (`handleWebSession`), password sign-in, 2FA
  // completion, and the cold boot.
  const commitSession = useCallback(
    async (
      input: CommitInput,
      options: {
        activate: boolean;
        oauth?: boolean;
        /** How the sign-in happened, for a platform's setup store only. */
        setup?: SetupSignInContext;
      },
    ): Promise<void> => {
      // A sign-in the person chose ends an earlier explicit sign-out here.
      if (options.activate) clearSilentBridgeSuppression();
      const isolatedOAuth = options.oauth === true && !input.deviceId && !input.deviceSecret;
      if (isolatedOAuth || hasIsolatedOAuthSession(runtime)) {
        sessionClient.resetLocalState();
        sessionClientHost.setDeviceCredential(null);
        await authStore.clear();
        await clearSessionStateRef.current();
      }
      if (isolatedOAuth) {
        if (!clientId)
          throw new Error('An isolated OAuth commit requires its registered client ID');
        setIsolatedOAuthSession(runtime, { sessionId: input.sessionId, clientId });
      } else {
        clearIsolatedOAuthSession(runtime);
        // What is held of a device this session is not on, or of one with nobody
        // on it, predates the session: signing the last account out revokes the
        // device's credentials, so the next sign-in gets a new device. Left in
        // place, the next projection read "nobody is signed in" from it and ended
        // the session being installed, and the socket stayed in the old device's
        // room. Before the token is planted, so nothing projects it in between.
        const held = sessionClient.getState();
        if (
          held &&
          (held.accounts.length === 0 || (input.deviceId && held.deviceId !== input.deviceId))
        ) {
          sessionClient.resetLocalState();
        }
      }
      if (input.accessToken) {
        oxyServices.session.setAccessToken(input.accessToken);
      }
      if (input.deviceState) {
        sessionClient.adoptState(input.deviceState);
      }

      // Persist the durable blob when the zero-cookie device credential is present.
      if (input.deviceId && input.deviceSecret) {
        try {
          const prior = await authStore.load();
          const next: PersistedAuthState = {
            sessionId: input.sessionId || prior?.sessionId || '',
            userId: input.userId || prior?.userId || '',
            deviceId: input.deviceId,
            deviceSecret: input.deviceSecret,
            ...(input.accessToken ? { accessToken: input.accessToken } : {}),
            ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
          };
          // A platform's setup store (`authStateStore`) is also told how the
          // sign-in happened; the platform's own stores never are.
          if (options.setup && !usesSharedDeviceCredential && authStoreRef.current) {
            await authStoreRef.current.save(next, options.setup);
          } else {
            await authStore.save(next);
          }
          sessionClientHost.setDeviceCredential({
            deviceId: input.deviceId,
            deviceSecret: input.deviceSecret,
          });
        } catch (persistError) {
          logger('Failed to persist auth state on commit', persistError);
        }
      }

      // Fast local mirror so the UI updates before the server round-trip; the
      // SessionClient projection below overwrites it with server truth. Batched
      // so the mirror and the active id land in ONE transition — unbatched, a
      // subscriber woken between them would see the new session list still
      // pointing at the previous active id.
      if (input.userId) {
        const now = new Date();
        runtime.batch(() => {
          runtime.mergeSessions(
            [
              {
                sessionId: input.sessionId,
                deviceId: input.deviceId ?? '',
                expiresAt:
                  input.expiresAt ||
                  new Date(now.getTime() + DEFAULT_SESSION_VALIDITY_MS).toISOString(),
                lastActive: now.toISOString(),
                userId: input.userId,
                isCurrent: true,
              },
            ],
            { merge: !isolatedOAuth },
          );
          runtime.setActiveSessionId(input.sessionId);
        });
      }

      // Register into the device set, hydrate the full user, and flip the
      // auth-resolution gate. A deliberate sign-in ACTIVATES the account and
      // BLOCKS on the reconcile (register + socket + sessions projection) before
      // resolving — unchanged ordering. The cold boot resolves auth from the
      // profile fetch FIRST and reconciles the device set in the background, so
      // first paint is not held behind those extra round-trips. Reconcile is
      // best-effort — a failure never fails the sign-in (cold boot re-registers
      // on the next load).
      await commitDeviceSetAndResolve({
        activate: options.activate,
        isolatedOAuth,
        hasDeviceState: input.deviceState !== undefined,
        userId: input.userId,
        fallbackUser: (input.user as unknown as User) ?? null,
        registerAndActivate: (userId) => sessionClient.registerAndActivate(userId),
        addCurrentAccount: () => sessionClient.addCurrentAccount(),
        startSocket: () => sessionClient.start(),
        syncFromClient,
        getCurrentUser: () => oxyServices.users.me(),
        loginSuccess: (fullUser) => runtime.setAccount(fullUser),
        onAuthStateChange: onAuthStateChangeRef.current,
        markAuthResolved: markAuthResolvedRef.current,
      });
      if (
        options.activate &&
        !isolatedOAuth &&
        !identity &&
        input.userId &&
        runtime.getSnapshot().account?.id === input.userId
      ) {
        if ((await authStore.setAutomaticIdentitySignInSuppressed?.(false)) === false)
          logger('Failed to release explicit sign-out intent after sign-in');
      }
    },
    [
      oxyServices,
      authStore,
      runtime,
      sessionClient,
      sessionClientHost,
      syncFromClient,
      logger,
      clientId,
      identity,
      usesSharedDeviceCredential,
    ],
  );
  const commitSessionRef = useRef(commitSession);
  commitSessionRef.current = commitSession;

  // Public `handleWebSession`: commit a session from the QR device flow. It is a
  // deliberate sign-in on THIS device, so it activates the account.
  const handleWebSession = useCallback(
    async (
      session: SessionLoginResponse | LoginSessionResult,
      setup?: SetupSignInContext,
    ): Promise<void> => {
      if (!session?.user || !session?.sessionId || !session.accessToken) {
        throw new Error('Session response did not include a usable session');
      }
      await commitSession(
        {
          sessionId: session.sessionId,
          accessToken: session.accessToken,
          deviceSecret: session.deviceSecret,
          deviceId: session.deviceId,
          expiresAt: session.expiresAt,
          userId: session.user.id,
          user: session.user,
        },
        { activate: true, ...(setup ? { setup } : {}) },
      );
    },
    [commitSession],
  );

  // ── Web third-party OAuth sign-in ──────────────────────────────────────────
  // The shared operation `OxySignInButton` (and any RP-owned button) delegates
  // to, so no consumer ever writes popup listeners or a token exchange. The
  // transport picks popup vs redirect from `webAuthMode`; both lanes land on the
  // SAME completion path (`completeOAuthCode`) and the same commit funnel here.
  const startWebOAuthSignInForContext = useCallback(
    (options: StartWebOAuthSignInOptions): Promise<WebOAuthSignInResult> =>
      startWebOAuthSignIn(
        {
          mode: webAuthMode,
          oxyServices,
          clientId,
          authorizeBaseUrl,
          identityBound: isIdentityBound,
          commitSession: (input) =>
            commitSessionRef.current(input, { activate: true, oauth: true }),
        },
        options,
      ),
    [webAuthMode, oxyServices, clientId, authorizeBaseUrl, isIdentityBound],
  );

  const startNativeOAuthSignInForContext = useCallback(
    (options: StartNativeOAuthSignInOptions) =>
      startNativeOAuthSignIn(
        {
          platform: Platform.OS === 'ios' || Platform.OS === 'android' ? 'native' : 'unsupported',
          oxyServices,
          clientId,
          authorizeBaseUrl,
          identityBound: isIdentityBound,
          commitSession: (input) =>
            commitSessionRef.current(input, { activate: true, oauth: true }),
        },
        options,
      ),
    [oxyServices, clientId, authorizeBaseUrl, isIdentityBound],
  );

  const requestOAuthConsentForContext = useCallback(
    (options: RequestOAuthConsentOptions): Promise<OAuthConsentResult> =>
      requestOAuthConsent(
        {
          platform:
            Platform.OS === 'web'
              ? 'web'
              : Platform.OS === 'ios' || Platform.OS === 'android'
                ? 'native'
                : 'unsupported',
          mode: webAuthMode,
          oxyServices,
          clientId,
          authorizeBaseUrl,
          identityBound: isIdentityBound,
          expectedUserId: user?.id ?? null,
          commitSession: (input) =>
            commitSessionRef.current(input, { activate: true, oauth: true }),
        },
        options,
      ),
    [webAuthMode, oxyServices, clientId, authorizeBaseUrl, isIdentityBound, user?.id],
  );

  // ── Unified account dialog ─────────────────────────────────────────────────
  // The single account-chooser + sign-in surface. Built ONCE per provider mount
  // and bound to the live `oxyServices` + `sessionClient` + this provider's
  // sign-in commit funnel, threaded through a ref so the controller keeps a
  // STABLE commit callback (rebuilding the controller on every commit-identity
  // change would drop its subscription + state).
  const handleWebSessionRef = useRef(handleWebSession);
  handleWebSessionRef.current = handleWebSession;

  // The live AccountDialog surface (a stacked Bloom surface), while open — the
  // SINGLE source of truth for "is the account dialog open". Held so
  // `openAccountDialog` can no-op when already open and `closeAccountDialog` /
  // `onSignedIn` can dismiss it. Its present→settle lifecycle is what drives the
  // reactive `accountDialogOpen` mirror below: presenting flips it true, the
  // surface settling (`result.finally`) flips it false — no other write site.
  const accountDialogSurfaceRef = useRef<SurfaceInstance<'AccountDialog'> | null>(null);

  // When the account dialog is shown by MORPHING an already-open route surface
  // (e.g. ManageAccount → the account switcher) it is pushed as a frame ONTO that
  // surface rather than presented as its own. This holds that host surface so the
  // close path can pop the AccountDialog frame back to it. `null` when the dialog
  // is its OWN detached surface (opened cold, with no surface underneath).
  const accountDialogHostRef = useRef<TrackedSurface | null>(null);

  // The single teardown for the account dialog wherever it lives: pop the morphed
  // frame back to its host surface (reshaping Manage ← switcher), or dismiss the
  // detached surface (whose settle then flips `accountDialogOpen`). Reads only
  // stable refs + `setAccountDialogOpen`, so its identity never changes.
  const dismissAccountDialogSurface = useCallback((): void => {
    const host = accountDialogHostRef.current;
    if (host) {
      accountDialogHostRef.current = null;
      setAccountDialogOpen(false);
      // A host that is already gone cannot pop; fall through to the detached surface.
      if (host.goBack()) return;
    }
    accountDialogSurfaceRef.current?.dismiss();
  }, []);

  // Never built while identity-bound: the dialog exists to CHOOSE an account,
  // and an identity-bound client has exactly one — the owner of the local
  // identity key. Leaving it `null` (the same shape consumers see with no
  // provider mounted) keeps its QR/polling machinery off entirely instead of
  // relying on UI-level filtering to hide it.
  const accountDialogControllerRef = useRef<AccountDialogController | null>(null);
  if (!isIdentityBound && !accountDialogControllerRef.current) {
    accountDialogControllerRef.current = createAccountDialogController({
      oxyServices,
      sessionClient,
      clientId,
      // The controller's sign-ins are approvals from a device the person holds
      // (the QR, the Commons identity): passwordless.
      commitSession: (session) => handleWebSessionRef.current(session, { method: 'qr' }),
      onSignedIn: () => {
        // Close the dialog: pop the morphed frame back to its host surface, or
        // dismiss the detached surface (whose settle flips `accountDialogOpen`).
        dismissAccountDialogSurface();
      },
      openUrl: (url) => {
        if (isWebBrowser()) {
          redirectToAuthorize(url);
          return;
        }
        void Linking.openURL(url);
      },
      // A phone's probe so the controller can detect an installed Commons and
      // deep-link straight into its approve screen (keeping the QR/polling live
      // as fallback). `undefined` on web mirrors the `openUrl` split — the
      // controller short-circuits, so `redirectToAuthorize` never runs for the
      // `oxycommons://` payload — and on a computer, which Commons never runs on.
      canOpenApp: resolveSignInDevice() === 'phone' ? (url) => Linking.canOpenURL(url) : undefined,
      // Which surface a sign-in starts from — a FACT only this consumer can
      // supply (headless core never touches a platform global). It decides
      // whether automatic delivery may take the same-device Commons deep link;
      // without it the controller stays `'unknown'` and that route never fires.
      platform: resolveDeliveryPlatform(),
    });
  }
  const accountDialogController = accountDialogControllerRef.current;

  // Every sign-in on the web PROVES the device this origin holds (ADR 0029 D2):
  // the QR claim and the email and password sign-ins send it, so the account lands on the
  // browser's shared device and every Oxy app holding it sees it at once.
  // Native is untouched: its apps already share a device through the keychain.
  useEffect(() => {
    if (!isWebBrowser()) return undefined;
    return oxyServices.session.setDeviceCredentialProvider(() =>
      registeredLaneRef.current.lane === 'device' && !hasIsolatedOAuthSession(runtime)
        ? loadPersistedDeviceCredential(authStore)
        : Promise.resolve(null),
    );
  }, [oxyServices, authStore, runtime]);

  // ── The browser bridge (ADR 0029 D2) ──────────────────────────────────────
  // The first time a person presses sign-in in this app on the web and it holds
  // no device credential, open auth.oxy.so/bridge FROM THE PRESS: it hands this
  // app a one-use code to join the browser's device and closes at once. Then
  // restore through the ordinary mint — signed in already if the browser is,
  // otherwise the dialog's sign-in carries the device proof. Never on page load,
  // never on auth.oxy.so itself, never identity-bound; a blocked window only
  // means this app signs in on a device of its own.
  const bridgeInFlightRef = useRef(false);
  const closeAccountDialogRef = useRef<() => void>(() => undefined);
  const startBrowserBridge = useCallback((): void => {
    if (
      registeredLaneRef.current.lane !== 'device' ||
      hasIsolatedOAuthSession(runtime) ||
      isIdentityBound ||
      !clientId ||
      !isWebBrowser() ||
      bridgeInFlightRef.current
    )
      return;
    if (authStoreRef.current?.heldDeviceCredential() !== null) return;
    const bridgeOrigin = resolveBridgeOrigin(authorizeBaseUrl);
    const pageOrigin = globalThis.location?.origin;
    if (!bridgeOrigin || !pageOrigin || pageOrigin === bridgeOrigin) return;
    const popup = openBridgeWindow();
    if (!popup) return;
    bridgeInFlightRef.current = true;
    void (async () => {
      const joined = await runBrowserBridge({
        popup,
        bridgeOrigin,
        oxyServices,
        clientId,
        redirectUri: authRedirectUri ?? pageOrigin,
      });
      if (!joined.ok) return;
      // A sign-in that finished while the bridge ran keeps its own credential.
      if ((await loadPersistedDeviceCredential(authStore)) !== null) return;
      const credential = { deviceId: joined.deviceId, deviceSecret: joined.deviceSecret };
      await authStore.save({ sessionId: '', userId: '', ...credential });
      sessionClientHost.setDeviceCredential(credential);
      const minted = await refreshDeviceSecretArm({ oxy: oxyServices, store: authStore });
      if (minted.status === 'invalid-secret') {
        await authStore.clear();
        sessionClientHost.setDeviceCredential(null);
        return;
      }
      if (minted.status !== 'ok') return;
      // The browser is already signed in: this app follows, and the dialog it
      // opened for a sign-in has nothing left to do.
      await commitSessionRef.current(
        {
          sessionId: minted.sessionId,
          accessToken: minted.token,
          userId: minted.userId,
          deviceState: minted.state,
        },
        { activate: false },
      );
      closeAccountDialogRef.current();
    })()
      .catch((bridgeError) => {
        logger('The browser bridge failed', bridgeError);
      })
      .finally(() => {
        bridgeInFlightRef.current = false;
      });
  }, [
    isIdentityBound,
    clientId,
    authorizeBaseUrl,
    authRedirectUri,
    oxyServices,
    authStore,
    sessionClientHost,
    logger,
    runtime,
  ]);

  const openClassifiedAccountDialog = useCallback(
    (view?: AccountDialogView): void => {
      if (
        registeredLaneRef.current.clientId !== clientIdProp ||
        registeredLaneRef.current.services !== oxyServices
      )
        return;
      if (registeredLaneRef.current.lane !== 'device' || hasIsolatedOAuthSession(runtime)) return;
      if (isIdentityBound) {
        // No controller was built, and there is nothing to choose: this app's user
        // is fixed to the owner of the local identity key.
        if (__DEV__) {
          loggerUtil.warn(
            'openAccountDialog ignored: the session is identity-bound (sessionMode: "identity")',
            { component: 'OxyContext', method: 'openAccountDialog' },
          );
        }
        return;
      }
      const nextView = view ?? 'accounts';
      // A new opening starts over.
      if (!accountDialogOpenRef.current) clearSignInFlows(accountDialogControllerRef.current);
      // Synchronously, while the press is still being handled.
      startBrowserBridge();
      accountDialogControllerRef.current?.setView(nextView);

      // Its own detached surface is already open → just re-point the view above.
      // A route surface (e.g. ManageAccount) may sit ON TOP of it, so re-pointing the
      // view is not enough: bring the AccountDialog frame back to the front too.
      if (accountDialogSurfaceRef.current) {
        const top = topRouteSurface();
        if (top) {
          accountDialogHostRef.current = top;
          top.navigate('AccountDialog', { initialView: nextView });
        } else {
          accountDialogSurfaceRef.current.navigate('AccountDialog', { initialView: nextView });
        }
        setAccountDialogOpen(true);
        return;
      }

      // When a route surface (e.g. ManageAccount) is already open, MORPH it in
      // place: push the AccountDialog as a frame ONTO that surface, so the panel
      // reshapes from that surface to the switcher and a back returns to it. With no
      // surface open (opened cold from a sign-in button), present the dialog as its
      // OWN detached surface — kept OUT of the `showBottomSheet` route-surface
      // lineage so closing the bottom-sheet session never touches it and vice-versa.
      // `navigate` is idempotent for the top frame (it replaces rather than
      // duplicates), so calling this while already morphed in just re-points the
      // view, and calling it after a back re-pushes the frame — no stale guard.
      const host = topRouteSurface();
      if (host) {
        accountDialogHostRef.current = host;
        host.navigate('AccountDialog', { initialView: nextView });
        setAccountDialogOpen(true);
        return;
      }

      const instance = presentDetached(
        'AccountDialog',
        { initialView: nextView },
        {
          placement: { base: 'bottom', md: 'center' },
          // A stray touch outside the account surface must leave it open.
          // System Back follows the header's current step, then the close button.
          dismissOnBackdrop: false,
          dismissOnBack: true,
          maxWidth: 420,
        },
      );
      accountDialogSurfaceRef.current = instance;
      // The surface settling is the ONE place `accountDialogOpen` flips false for
      // the detached path — covering every dismiss (close button, `onSignedIn`,
      // programmatic `closeAccountDialog`, host unmount). The morphed path clears
      // its own state in `dismissAccountDialogSurface`.
      instance.result.finally(() => {
        if (accountDialogSurfaceRef.current === instance) {
          accountDialogSurfaceRef.current = null;
          setAccountDialogOpen(false);
        }
      });
      setAccountDialogOpen(true);
    },
    [isIdentityBound, startBrowserBridge, runtime, clientIdProp, oxyServices],
  );

  const openAccountDialog = useCallback(
    (view?: AccountDialogView): void => {
      if (
        registeredLaneRef.current.clientId !== clientIdProp ||
        registeredLaneRef.current.services !== oxyServices
      )
        return;
      if (registeredLaneRef.current.lane === 'device') {
        // Preserve the browser bridge's synchronous user-gesture path.
        openClassifiedAccountDialog(view);
        return;
      }
      void Promise.resolve()
        .then(() => ensureDeviceSessionLane())
        .then(() => openClassifiedAccountDialog(view))
        .catch((error) => {
          handleAuthError(error, {
            defaultMessage: 'Sign in failed',
            code: 'LOGIN_ERROR',
            onError,
            setAuthError: (message) => runtime.setError(message),
            logger,
          });
        });
    },
    [
      ensureDeviceSessionLane,
      openClassifiedAccountDialog,
      onError,
      runtime,
      logger,
      clientIdProp,
      oxyServices,
    ],
  );

  const closeAccountDialog = useCallback((): void => {
    accountDialogControllerRef.current?.cancelSignIn();
    dismissAccountDialogSurface();
  }, [dismissAccountDialogSurface]);
  useEffect(() => {
    closeAccountDialogRef.current = closeAccountDialog;
  }, [closeAccountDialog]);

  // Start driving the dialog on mount; tear it down on unmount.
  useEffect(() => {
    const controller = accountDialogControllerRef.current;
    controller?.start();
    return () => controller?.destroy();
  }, []);

  // Expose the live open/close controls to the imperative manager so
  // Imperative `openAccountDialog('signin')` (and app-level sign-in handlers) works.
  useEffect(
    () => registerAccountDialogControls({ open: openAccountDialog, close: closeAccountDialog }),
    [openAccountDialog, closeAccountDialog],
  );

  // Broadcast visibility so `OxySignInButton`'s "Signing in…" affordance stays
  // accurate regardless of what opened or dismissed the dialog.
  useEffect(() => {
    notifyAccountDialogVisibility(accountDialogOpen);
  }, [accountDialogOpen]);

  // A closed dialog forgets the sign-in or sign-up step it was on, except one
  // that has just signed in: the dialog still shows it while it animates away.
  // (While it is open the step survives a remount — `signInFlowStore`.)
  useEffect(() => {
    accountDialogOpenRef.current = accountDialogOpen;
    if (!accountDialogOpen) closeSignInFlows(accountDialogControllerRef.current);
  }, [accountDialogOpen]);

  // ── Cached first paint ───────────────────────────────────────────────────
  // Keep the profile the runtime holds for the signed-in account, so the next
  // cold boot can paint it before the network answers. Only for a device-lane
  // account session: an identity-bound client and an isolated OAuth session
  // always boot through the network. A sign-out deletes it.
  // On the web the account's summary also goes where a page without React
  // reads it before its first draw (`peekWebSession`, core's web session):
  // `localStorage` is synchronous, the profile cache above is not.
  const cachedAccountJsonRef = useRef<string | null>(null);
  useEffect(() => {
    if (!cachedBoot || identity) return;
    const web = isWebBrowser() && usesSharedDeviceCredential;
    if (user === null) {
      if (cachedAccountJsonRef.current !== null) {
        cachedAccountJsonRef.current = null;
        void cachedBoot.clearAccount();
        if (web) saveWebSessionAccountSummary(null);
      }
      return;
    }
    if (registeredLaneRef.current.lane !== 'device' || hasIsolatedOAuthSession(runtime)) return;
    const json = JSON.stringify(user);
    if (json === cachedAccountJsonRef.current) return;
    cachedAccountJsonRef.current = json;
    void cachedBoot.saveAccount(user);
    if (web) saveWebSessionAccountSummary(user);
  }, [cachedBoot, identity, user, runtime, usesSharedDeviceCredential]);

  // Paint the session saved on this device: the bearer it left (when still
  // valid), the session mirror, the account from its cached profile, auth
  // resolved. Local reads only; the boot checks it all in the background.
  const paintCachedSession = useCallback(async (): Promise<boolean> => {
    const cache = cachedBootRef.current;
    if (identity || !clientIdProp || !cache) return false;
    const cached = await cache.readSession(clientIdProp, authStore);
    const selected = registeredLaneRef.current;
    if (
      !cached ||
      selected.clientId !== clientIdProp ||
      selected.services !== oxyServices ||
      selected.lane === 'oauth'
    ) {
      return false;
    }
    if (selected.lane === null) {
      // The cached verdict stands in for the registry until it answers, so the
      // refresh handler, lost-token recovery and sign-in treat this app as the
      // device lane it was on last run.
      selected.lane = 'device';
      selected.provisional = true;
    }
    if (cached.warmToken) oxyServices.session.setAccessToken(cached.warmToken);
    await syncDeviceCredentialToHost();
    const now = new Date();
    runtime.batch(() => {
      runtime.mergeSessions(
        [
          {
            sessionId: cached.sessionId,
            deviceId: cached.deviceId,
            expiresAt: new Date(now.getTime() + DEFAULT_SESSION_VALIDITY_MS).toISOString(),
            lastActive: now.toISOString(),
            userId: cached.userId,
            isCurrent: true,
          },
        ],
        { merge: true },
      );
      runtime.setActiveSessionId(cached.sessionId);
      runtime.setAccount(cached.user);
    });
    onAuthStateChangeRef.current?.(cached.user);
    markAuthResolvedRef.current();
    return true;
  }, [identity, clientIdProp, authStore, oxyServices, runtime, syncDeviceCredentialToHost]);

  // A painted session the server could not be asked about yet stays on screen
  // and is asked again: on the lost-token backoff, and at once when the device
  // comes back online. Signed out meanwhile, there is nothing left to ask.
  const cachedSessionCheckRef = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    attempt: number;
    runNow: (() => void) | null;
  }>({ timer: null, attempt: 0, runNow: null });
  const scheduleCachedSessionCheck = useCallback(
    (retry: () => Promise<void>): void => {
      const check = cachedSessionCheckRef.current;
      if (check.timer !== null) clearTimeout(check.timer);
      const run = (): void => {
        if (check.timer !== null) clearTimeout(check.timer);
        check.timer = null;
        check.runNow = null;
        if (runtime.getSnapshot().account === null) return;
        retry().catch((retryError) => {
          logger('Failed to check the cached session', retryError);
        });
      };
      const delay =
        TOKEN_RECOVERY_BACKOFF_MS[Math.min(check.attempt, TOKEN_RECOVERY_BACKOFF_MS.length - 1)];
      check.attempt += 1;
      check.runNow = run;
      check.timer = setTimeout(run, delay);
    },
    [runtime, logger],
  );
  useEffect(
    () => () => {
      const check = cachedSessionCheckRef.current;
      if (check.timer !== null) clearTimeout(check.timer);
      check.timer = null;
      check.runNow = null;
    },
    [],
  );

  // ── The silent bridge (ADR 0029 D4, amended 2027-01-02) ─────────────────────
  // A direct visit to an official web app from a browser that is already signed in to Oxy elsewhere:
  // the boot below ends signed out with no device credential, so the page is sent once through
  // auth.oxy.so/bridge (`mode=redirect`), which answers with a one-use join code only if a session
  // exists, and the return is redeemed here before the next boot. See `oauth/silentBridge.ts`.
  /** Redeem the code this tab's silent attempt came back with. `true` when the tab was sent on. */
  const joinFromSilentBridgeReturn = useCallback(async (): Promise<boolean> => {
    if (!isWebBrowser() || !clientId || isIdentityBound) return false;
    const returned = readSilentBridgeReturn();
    if (!returned) return false;
    try {
      if ((await loadPersistedDeviceCredential(authStore)) === null) {
        const joined = await oxyServices.devices.joinBrowser({
          code: returned.code,
          codeVerifier: returned.codeVerifier,
          clientId,
          redirectUri: returned.redirectUri,
        });
        await authStore.save({
          sessionId: '',
          userId: '',
          deviceId: joined.deviceId,
          deviceSecret: joined.deviceSecret,
        });
      }
    } catch (joinError) {
      logger('Joining the browser device from the silent bridge failed', joinError);
    }
    // The redirect URI is the app's root: the page the visitor asked for is put back.
    const here = `${globalThis.location?.pathname ?? '/'}${globalThis.location?.search ?? ''}`;
    if (returned.returnTo !== here) {
      globalThis.location.replace(returned.returnTo);
      return true;
    }
    return false;
  }, [authStore, clientId, isIdentityBound, logger, oxyServices]);

  /** After a boot that ended signed out with nothing to restore, ask the browser once. */
  const maybeStartSilentBridge = useCallback(async (): Promise<void> => {
    if (
      !isWebBrowser() ||
      !clientId ||
      isIdentityBound ||
      registeredLaneRef.current.lane !== 'device' ||
      hasIsolatedOAuthSession(runtime) ||
      runtime.getSnapshot().account !== null ||
      oxyServices.session.accessToken ||
      (await loadPersistedDeviceCredential(authStore)) !== null
    )
      return;
    const bridgeOrigin = resolveBridgeOrigin(authorizeBaseUrl);
    const pageOrigin = globalThis.location?.origin;
    if (!bridgeOrigin || !pageOrigin || pageOrigin === bridgeOrigin) return;
    if (!silentBridgeAllowed()) return;
    await beginSilentBridge({
      bridgeOrigin,
      clientId,
      redirectUri: authRedirectUri ?? pageOrigin,
      returnTo: `${globalThis.location.pathname}${globalThis.location.search}`,
    });
  }, [
    authRedirectUri,
    authStore,
    authorizeBaseUrl,
    clientId,
    isIdentityBound,
    oxyServices,
    runtime,
  ]);

  // ── Cold boot ────────────────────────────────────────────────────────────
  // Device-first session restore via `runProviderColdBoot` (see boot/runProviderColdBoot.ts).
  const runColdBoot = useCallback(async (): Promise<void> => {
    // Resolve the pin BEFORE any boot lane runs: `getPinnedAccountId()` is a
    // SYNCHRONOUS read on `SessionClient`'s apply path, and a stale `null` there
    // would let a pinned client behave like an account-mode one for the first
    // state it applies (including re-electing the device's active account).
    // A silent bridge return is redeemed before anything reads the store; a tab it sent on has
    // nothing more to do here.
    if (await joinFromSilentBridgeReturn()) return;
    await runProviderColdBoot({
      oxyServices,
      authStore,
      clientId: clientIdProp,
      authRedirectUri,
      sessionMode,
      identity: identity?.binding,
      useSharedDeviceCredential: usesSharedDeviceCredential,
      resolveSessionLane: resolveRegisteredLane,
      beforeDeviceBoot: identity
        ? async () => {
            await identity.ensurePinnedAccountId();
          }
        : undefined,
      afterDeviceBoot: identity
        ? async () => {
            await identity.refreshPinnedAccountId();
          }
        : undefined,
      sessionClient,
      syncDeviceCredentialToHost,
      commitSession: (input, options) => commitSessionRef.current(input, options),
      markAuthResolved: () => markAuthResolvedRef.current(),
      setTokenReady,
      paintCachedSession,
      onCachedSessionRejected: () => clearSessionStateRef.current(),
      onCachedSessionUnconfirmed: scheduleCachedSessionCheck,
    });
    await maybeStartSilentBridge();
    // The boot may have (re-)established the identity session or cleared a pin
    // whose key no longer exists, so re-resolve rather than trusting the memo
    // taken before it ran.
  }, [
    joinFromSilentBridgeReturn,
    maybeStartSilentBridge,
    resolveRegisteredLane,
    oxyServices,
    authStore,
    clientIdProp,
    authRedirectUri,
    sessionMode,
    identity,
    usesSharedDeviceCredential,
    syncDeviceCredentialToHost,
    sessionClient,
    setTokenReady,
    paintCachedSession,
    scheduleCachedSessionCheck,
  ]);

  useEffect(() => {
    if (initialized) {
      return;
    }
    if (!storage) {
      return;
    }
    setInitialized(true);
    runColdBoot().catch((error) => {
      if (__DEV__) {
        logger('Cold boot failed', error);
      }
    });
  }, [runColdBoot, storage, initialized, logger]);

  // Reconcile device state on foreground: suspended native apps and background
  // tabs may miss a sibling's active-context switch or socket pushes.
  useEffect(() => {
    let disposed = false;
    let pending: Promise<void> | null = null;
    const reconcile = (): void => {
      if (disposed || pending || hasIsolatedOAuthSession(runtime)) return;
      pending = (async (): Promise<void> => {
        if (
          (!isWebBrowser() && !identity) ||
          (!oxyServices.session.accessToken && sessionClientHost.getDeviceCredential())
        ) {
          // The scheduler/preflight/401 paths own the same mint single-flight.
          await oxyServices.http.refreshAccessToken('preflight');
        }
        if (disposed || hasIsolatedOAuthSession(runtime)) return;
        if (!isWebBrowser() && !identity) await syncDeviceCredentialToHost();
        // No bearer after the mint above means there is no session to read: the device is signed
        // out (or the mint failed and its own lane retries). Reading the device state sends no
        // credential of its own, so asking would only draw a 401 in the console on every
        // signed-out load.
        if (!oxyServices.session.accessToken) {
          return;
        }
        await sessionClient.bootstrap();
        if (disposed || hasIsolatedOAuthSession(runtime)) return;
        await syncFromClient();
      })()
        .catch(() => undefined)
        .finally(() => {
          pending = null;
        });
    };
    if (isWebBrowser()) {
      const onVisibility = (): void => {
        if (document.visibilityState === 'visible') reconcile();
      };
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        disposed = true;
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }
    let previousState = AppState.currentState;
    const subscription = AppState.addEventListener('change', (state) => {
      const resumed =
        state === 'active' && (previousState === 'inactive' || previousState === 'background');
      previousState = state;
      if (resumed) reconcile();
    });
    return () => {
      disposed = true;
      subscription.remove();
    };
  }, [
    oxyServices,
    sessionClient,
    sessionClientHost,
    syncFromClient,
    syncDeviceCredentialToHost,
    identity,
    runtime,
  ]);

  // Reconnect heal: when connectivity transitions offline→online while there is
  // no live access token but a persisted device credential exists, re-mint ONCE
  // through the SAME shared single-flight lane the scheduler / tab-focus
  // reconcile / 401 path use — never a private mint lane, so this can't
  // double-rotate the device secret against them. A device that cold-booted
  // OFFLINE skipped the network mint step, so its session is otherwise only
  // recovered by the next scheduled re-mint; healing on the reconnect edge makes
  // recovery immediate. bloom-data's `environment` is fed by OxyProvider's
  // NetInfo listener (native) and the browser's own events (web), so this
  // reuses the one connectivity signal instead of opening a second NetInfo
  // subscription. Works on native and web alike.
  useEffect(() => {
    // `online` fires only on the offline→online edge, never on subscribe.
    return environment.subscribe((event) => {
      if (event !== 'online') {
        return;
      }
      cachedSessionCheckRef.current.runNow?.();
      void (async () => {
        if (hasIsolatedOAuthSession(runtime)) return;
        if (oxyServices.session.accessToken || !sessionClientHost.getDeviceCredential()) {
          return;
        }
        await oxyServices.http.refreshAccessToken('preflight');
        if (!oxyServices.session.accessToken) {
          return;
        }
        await sessionClient.bootstrap();
        await syncFromClient();
      })().catch(() => undefined);
    });
  }, [oxyServices, sessionClient, sessionClientHost, syncFromClient, runtime]);

  // Exposed `refreshSessions`: re-bootstrap the server-authoritative device
  // state and reproject — the manual counterpart to the realtime socket.
  const refreshSessionsForContext = useCallback(async (): Promise<void> => {
    if (hasIsolatedOAuthSession(runtime))
      throw new Error('An isolated OAuth session has no shared device sessions');
    await sessionClient.bootstrap();
    await syncFromClient();
  }, [sessionClient, syncFromClient, runtime]);

  // Exposed `switchSession`: route through the server-authoritative
  // `SessionClient`. Resolve the target account from the current device state,
  // ask the server to switch, reproject, and return the now-active user.
  //
  // Identity-bound providers reject: this is the session-keyed twin of
  // `switchToAccount`, so leaving it live would be a bypass around the same rule.
  const switchSessionForContext = useCallback(
    async (sessionId: string): Promise<User> => {
      if (hasIsolatedOAuthSession(runtime))
        throw new Error('An isolated OAuth session cannot switch device sessions');
      if (isIdentityBound) {
        throw new IdentityBoundSessionError('switchSession');
      }
      const targetAccountId = sessionClient
        .getState()
        ?.accounts.find((account) => account.sessionId === sessionId)?.accountId;
      if (!targetAccountId) {
        throw new Error(`No device account found for session "${sessionId}"`);
      }
      await sessionClient.switchAccount(targetAccountId);
      await syncFromClient();
      const activeUser = runtime.getSnapshot().account;
      if (!activeUser) {
        throw new Error('Active account profile could not be resolved after switch');
      }
      return activeUser;
    },
    [isIdentityBound, runtime, sessionClient, syncFromClient],
  );

  // Thin passthroughs to the platform-agnostic KeyManager. NOTE: both now THROW
  // `IdentityUnavailableError` (from `@oxy.so/core`) when identity storage is
  // locked/unreadable, instead of flattening that into `false`/`null`. We keep
  // the signatures and deliberately let the typed error PROPAGATE to the caller
  // — a locked keychain must never be misreported as "no identity". `hasIdentity`
  // still resolves `false` and `getPublicKey` still resolves `null` for a genuine
  // absence.
  const hasIdentity = useCallback(
    async (): Promise<boolean> => (await loadIdentityCrypto()).KeyManager.hasIdentity(),
    [],
  );
  const getPublicKey = useCallback(
    async (): Promise<string | null> => (await loadIdentityCrypto()).KeyManager.getPublicKey(),
    [],
  );

  const showBottomSheetForContext = useCallback(
    (screenOrConfig: RouteName | { screen: RouteName; props?: Record<string, unknown> }) => {
      globalShowBottomSheet(screenOrConfig);
    },
    [],
  );

  const { openAvatarPicker } = useAvatarPicker({
    oxyServices,
    currentLanguage,
    activeSessionId,
  });

  const {
    accounts,
    refreshAccounts,
    switchToAccount,
    createAccount: createAccountFn,
  } = useOxyAccountGraph({
    isAuthenticated,
    tokenReady,
    initialized,
    identityBound: isIdentityBound,
    isolatedOAuth: readIsolatedOAuthSession(runtime) !== null,
    oxyServices,
    sessionClient,
    syncFromClient,
    commitSession,
    accountDialogControllerRef,
    clearSessionStateRef,
  });

  // The account switch, run by the runtime BETWEEN committing the new subject's
  // bearer and waking anybody (ADR 0002). It used to trail the two branches of
  // `switchToAccount`, which meant a switch pushed over the socket by another
  // app on this device got none of it.
  //
  // Every transition opens the subject's own store, so nothing woken by the
  // switch can read the previous account's records and nothing needs wiping.
  // A sign-out deletes the signed-out account's data from the device. An
  // initial sign-in has no account graph to refresh yet.
  const handleSubjectChange = useCallback(
    ({ previous, next }: SubjectTransition): void => {
      accountData.open(next);
      if (next === null && previous !== null) void accountData.forget(previous);
      if (previous === null || next === null) {
        return;
      }
      void refreshAccounts();
    },
    [accountData, refreshAccounts],
  );
  subjectChangeRef.current = handleSubjectChange;

  // An undecodable bearer keeps the existing compatibility behavior. A known
  // different subject is never ready while the account projection catches up.
  const canUsePrivateApi =
    authResolved && isAuthenticated && tokenReady && hasAccessToken && !subjectMismatch;
  const isPrivateApiPending =
    !authResolved || (isAuthenticated && (!tokenReady || !hasAccessToken || subjectMismatch));

  // Keep the native background credential in step with this session, so native
  // background code (a widget worker) can authenticate with no JS runtime. Inert
  // unless the app opted in. Placed AFTER `canUsePrivateApi` because provisioning
  // needs a bearer, and keyed on the signed-in account so a sign-out or an
  // account switch revokes the credential before anything else happens.
  useBackgroundSessionSync({
    // A platform's own store (`authStateStore`) means no credential of ours
    // anywhere else, the background one included.
    enabled: backgroundSession && usesSharedDeviceCredential,
    oxyServices,
    userId: user?.id ?? null,
    canUsePrivateApi,
  });

  const contextValue: OxyContextState = useMemo(
    () => ({
      user,
      sessions,
      activeSessionId,
      isAuthenticated,
      isLoading,
      isTokenReady: tokenReady,
      hasAccessToken,
      canUsePrivateApi,
      isPrivateApiPending,
      isAuthResolved: authResolved,
      isStorageReady: snapshot.storageReady,
      sessionMode: isIdentityBound ? 'identity' : 'account',
      webAuthMode,
      error,
      currentLanguage,
      isLanguageReady: isLanguageReady && entryLink.campaignReady,
      isAccountLanguageKnown: false,
      campaignAttribution: entryLink.campaignAttribution,
      currentLanguages,
      currentLanguageMetadata,
      currentLanguageName,
      currentNativeLanguageName,
      hasIdentity,
      getPublicKey,
      signIn,
      revokeSuspiciousSignIn,
      handleWebSession,
      startWebOAuthSignIn: startWebOAuthSignInForContext,
      startNativeOAuthSignIn: startNativeOAuthSignInForContext,
      requestOAuthConsent: requestOAuthConsentForContext,
      logout,
      deleteAccount,
      logoutAll,
      switchSession: switchSessionForContext,
      removeSession: logout,
      refreshSessions: refreshSessionsForContext,
      setLanguage,
      setLanguages,
      getDeviceSessions,
      logoutAllDeviceSessions,
      updateDeviceName,
      clearSessionState,
      clearAllAccountData,
      storageKeyPrefix,
      clientId,
      oxyServices,
      sessionClient,
      useFollow,
      showBottomSheet: showBottomSheetForContext,
      openAvatarPicker,
      accountDialogController,
      isAccountDialogOpen: accountDialogOpen,
      openAccountDialog,
      closeAccountDialog,
      accounts,
      switchToAccount,
      refreshAccounts,
      createAccount: createAccountFn,
    }),
    [
      user,
      sessions,
      activeSessionId,
      isAuthenticated,
      isLoading,
      tokenReady,
      hasAccessToken,
      canUsePrivateApi,
      isPrivateApiPending,
      authResolved,
      snapshot.storageReady,
      isIdentityBound,
      webAuthMode,
      error,
      currentLanguage,
      isLanguageReady,
      entryLink.campaignReady,
      entryLink.campaignAttribution,
      currentLanguages,
      currentLanguageMetadata,
      currentLanguageName,
      currentNativeLanguageName,
      hasIdentity,
      getPublicKey,
      signIn,
      revokeSuspiciousSignIn,
      handleWebSession,
      startWebOAuthSignInForContext,
      startNativeOAuthSignInForContext,
      requestOAuthConsentForContext,
      logout,
      deleteAccount,
      logoutAll,
      switchSessionForContext,
      refreshSessionsForContext,
      setLanguage,
      setLanguages,
      getDeviceSessions,
      logoutAllDeviceSessions,
      updateDeviceName,
      clearSessionState,
      clearAllAccountData,
      storageKeyPrefix,
      clientId,
      oxyServices,
      sessionClient,
      showBottomSheetForContext,
      openAvatarPicker,
      accountDialogController,
      accountDialogOpen,
      openAccountDialog,
      closeAccountDialog,
      accounts,
      switchToAccount,
      refreshAccounts,
      createAccountFn,
    ],
  );

  const authActionsValue = useMemo<OxyAuthActionsContextState>(
    () => ({
      ensureDeviceSessionLane,
      signIn,
      logout,
      logoutAll,
      refreshSessions: refreshSessionsForContext,
      oxyServices,
      switchToAccount,
      hasIdentity,
      getPublicKey,
      showBottomSheet: showBottomSheetForContext,
      openAvatarPicker,
      openAccountDialog,
    }),
    [
      ensureDeviceSessionLane,
      signIn,
      logout,
      logoutAll,
      refreshSessionsForContext,
      oxyServices,
      switchToAccount,
      hasIdentity,
      getPublicKey,
      showBottomSheetForContext,
      openAvatarPicker,
      openAccountDialog,
    ],
  );

  // Two contexts, deliberately. The inner one carries the wide compatibility
  // value every `useOxy()` consumer reads, rebuilt whenever any of its members
  // moves. The outer one carries the runtime reference, which never changes
  // identity — so `useActiveAccount()` and friends re-render on the fact they
  // selected and nothing else. Phase 8 retires the inner one.
  return (
    <DataProvider store={accountData.store}>
      <OxyRuntimeHandleProvider value={runtime}>
        <OxyAuthActionsContext.Provider value={authActionsValue}>
          <OxyRuntimeContext.Provider value={contextValue}>
            <AppAssertionProvider
              oxyServices={oxyServices}
              clientId={clientId}
              userId={canUsePrivateApi ? (user?.id ?? null) : null}
              sessionId={canUsePrivateApi ? activeSessionId : null}
              storage={storage}
              storageKeyPrefix={storageKeyPrefix}
            >
              {children}
            </AppAssertionProvider>
          </OxyRuntimeContext.Provider>
        </OxyAuthActionsContext.Provider>
      </OxyRuntimeHandleProvider>
    </DataProvider>
  );
};
