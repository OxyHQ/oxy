/**
 * Lightweight `@oxy.so/services` stub for unit tests in the Commons package.
 *
 * `useOxy()` is implemented with `useSyncExternalStore` so that calls to
 * `__setOxyState({...})` outside of React are immediately reflected in any
 * mounted consumer's next render. `useOnlineStatus()` is similarly controllable
 * via `__setOnlineStatus(...)`, and the shared device-notifications adapter via
 * the `__…Notification…` helpers at the bottom of this file.
 */

import { createElement, useEffect, useSyncExternalStore, type ReactElement } from 'react';
import type { PushTokenPlatform } from '@oxy.so/core';

/**
 * The SDK methods these tests double, by their `@oxy.so/core` 3 location.
 * Tests hand `__setOxyState` a flat record of `jest.fn`s keyed by these names;
 * the stub nests each under its namespace, so the code under test sees the
 * real `oxyServices.<namespace>.<method>` shape and the test still asserts on
 * its own `jest.fn`.
 */
const NAMESPACED: Record<string, string> = {
  updateProfile: 'users.updateMe',
  getCommonsApprovalInfo: 'auth.commons.approvalInfo',
  markCommonsApprovalOpened: 'auth.commons.markOpened',
  approveCommonsSignIn: 'auth.commons.approve',
  denyCommonsSignIn: 'auth.commons.deny',
  registerPushToken: 'notifications.registerPushToken',
  unregisterPushToken: 'notifications.unregisterPushToken',
  markNotificationAsRead: 'notifications.markRead',
  getPublicCard: 'civic.publicCard',
  getReputationBalance: 'reputation.balance',
  getMyReputationBalance: 'reputation.balance',
  getReputationTransactions: 'reputation.transactions',
  getFileDownloadUrl: 'assets.publicUrl',
  getMyIdPayload: 'civic.idPayload',
  buildAttestQrPayload: 'civic.buildAttestQrPayload',
  submitRealLifeAttestation: 'civic.attest',
  getValidatorInbox: 'civic.validation.inbox',
  submitValidationVote: 'civic.validation.vote',
  denyValidation: 'civic.validation.deny',
  getMyPersonhood: 'civic.personhood',
  getPersonhood: 'civic.personhood',
  vouchForPerson: 'civic.vouch',
  withdrawVouch: 'civic.withdrawVouch',
  listMyCredentials: 'civic.credentials.list',
  listCredentials: 'civic.credentials.list',
  verifyCredential: 'civic.credentials.verify',
  issueCredential: 'civic.credentials.issue',
  revokeCredential: 'civic.credentials.revoke',
  getMyNode: 'nodes.mine',
  registerNode: 'nodes.register',
  provisionManagedVault: 'nodes.provisionManagedVault',
  removeMyNode: 'nodes.removeMine',
  notifyNodeIngest: 'nodes.notifyIngest',
  deleteAccount: 'users.deleteMe',
  rotateKey: 'identity.rotateKey',
  backupStatus: 'identity.backup.status',
};

/** A flat record of doubles, keyed by the names in {@link NAMESPACED}. */
type MockOxyServices = Record<string, jest.Mock>;

/** The namespaced client the code under test receives. */
type NamespacedOxyServices = Record<string, unknown>;

function toNamespaced(flat: MockOxyServices | null): NamespacedOxyServices | null {
  if (!flat) return null;
  const out: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(flat)) {
    if (name === 'getCurrentUserId') {
      // A getter in 3.0: `oxyServices.session.userId`.
      out.session ??= {};
      const session = out.session as Record<string, unknown>;
      Object.defineProperty(session, 'userId', {
        get: () => fn(),
        enumerable: true,
        configurable: true,
      });
      continue;
    }
    const path = (NAMESPACED[name] ?? name).split('.');
    let node = out;
    for (const key of path.slice(0, -1)) {
      node[key] ??= {};
      node = node[key] as Record<string, unknown>;
    }
    node[path[path.length - 1]] = fn;
  }
  return out;
}

interface MockSessionClient {
  getState: () => { deviceId: string } | null;
}

interface MockOxyState {
  user: {
    id?: string;
    username?: string;
    /** Structured name; `displayName` is optional, exactly as the SDK types it. */
    name?: { displayName?: string };
    languages?: string[];
    avatar?: string | null;
  } | null;
  isAuthenticated: boolean;
  isAuthResolved: boolean;
  /**
   * The SDK's "a usable bearer is planted" verdict — the gate consumer apps use
   * before any private (bearer-authed) call. Defaults to `false`; tests that
   * exercise a private-API path set it explicitly.
   */
  canUsePrivateApi: boolean;
  /** Device-session client; `null` when no device state has been resolved. */
  sessionClient: MockSessionClient | null;
  isLoading: boolean;
  /** The active UI locale, as the real SDK derives it. */
  currentLanguage: string;
  /** The ordered account locales (primary first), or the single guest locale. */
  currentLanguages: string[];
  oxyServices: NamespacedOxyServices | null;
  /** The SDK key sign-in the silent/biometric sign-in hooks delegate to. */
  signIn: jest.Mock;
}

function makeDefaultState(): MockOxyState {
  return {
    user: null,
    isAuthenticated: false,
    // Defaults to `true`: these tests assert the settled onboarding status,
    // i.e. after the SDK's device-first cold boot has concluded. Set it to
    // `false` explicitly to exercise the still-resolving ("checking") window.
    isAuthResolved: true,
    canUsePrivateApi: false,
    sessionClient: null,
    isLoading: false,
    currentLanguage: 'en-US',
    currentLanguages: [],
    oxyServices: toNamespaced({ updateProfile: jest.fn(async () => undefined) }),
    signIn: jest.fn(async () => ({ id: 'mock-user' })),
  };
}

let state: MockOxyState = makeDefaultState();
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function __setOxyState(
  next: Partial<Omit<MockOxyState, 'oxyServices'>> & { oxyServices?: MockOxyServices | null },
): void {
  const { oxyServices, ...rest } = next;
  state = {
    ...state,
    ...rest,
    ...(oxyServices !== undefined ? { oxyServices: toNamespaced(oxyServices) } : {}),
  };
  emit();
}

// Guest override writer: stores a single locale and makes it the active locale.
const setLanguage = jest.fn(async (locale: string): Promise<void> => {
  __setOxyState({ currentLanguage: locale, currentLanguages: [locale] });
});

// Account writer: `{ languages }` sets the ordered account locales; the derived
// `currentLanguage` then follows `languages[0]`.
const updateProfileRun = jest.fn(async (updates: { languages?: string[] }): Promise<void> => {
  const languages = updates.languages;
  if (languages && languages.length > 0) {
    __setOxyState({ currentLanguage: languages[0], currentLanguages: languages });
  }
});

export function __resetOxyState(): void {
  state = makeDefaultState();
  setLanguage.mockClear();
  updateProfileRun.mockClear();
  oxyRuntime.getSnapshot.mockClear();
  oxyRuntime.setError.mockClear();
  emit();
  oxyEventHandlers.clear();
}

/** Exposes the locale writer spies for call assertions. */
export function __getLanguageMocks(): {
  setLanguage: jest.Mock;
  updateProfileRun: jest.Mock;
} {
  return { setLanguage, updateProfileRun };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): MockOxyState {
  return state;
}

export const useOxy = (): MockOxyState & { setLanguage: jest.Mock } => {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { ...snapshot, setLanguage };
};

export function useUpdateProfile(): { run: jest.Mock; isPending: boolean } {
  return { run: updateProfileRun, isPending: false };
}

/**
 * The provider's runtime, as code read after an await sees it: the session now
 * (signed in once the mock state is) and the error setter.
 */
export const oxyRuntime = {
  getSnapshot: jest.fn(() => ({ account: state.isAuthenticated ? (state.user ?? {}) : null })),
  setError: jest.fn(),
};
export const useOxyRuntime = (): typeof oxyRuntime => oxyRuntime;

/**
 * Error funnel stub — mirrors the real signature: it invokes the caller's
 * `setAuthError` with the default message so a rejected flow still surfaces a
 * message, without pulling in the real toast/logging machinery.
 */
export const handleAuthError = jest.fn(
  (
    _error: unknown,
    opts?: { defaultMessage?: string; setAuthError?: (message: string) => void },
  ): void => {
    opts?.setAuthError?.(opts.defaultMessage ?? 'Authentication error');
  },
);

/** Hydration hook — a no-op in tests. */
export const useCurrentUser = (): { value: undefined } => ({ value: undefined });

/** Brand mark — a marker element; the real SVG needs the native renderer. */
export const LogoIcon = (): ReactElement =>
  createElement('span', { 'data-testid': 'oxy-logo-icon' });

/* -------------------------------------------------------------------------- */
/*  Online status                                                             */
/* -------------------------------------------------------------------------- */

let online = true;
const onlineListeners = new Set<() => void>();

export function __setOnlineStatus(next: boolean): void {
  online = next;
  for (const fn of onlineListeners) fn();
}

export const useOnlineStatus = (): boolean =>
  useSyncExternalStore(
    (listener: () => void) => {
      onlineListeners.add(listener);
      return () => {
        onlineListeners.delete(listener);
      };
    },
    () => online,
    () => online,
  );

/* -------------------------------------------------------------------------- */
/*  Server-pushed events (useOxyEvent)                                       */
/* -------------------------------------------------------------------------- */

type OxyEventHandler = (payload: unknown) => void;
const oxyEventHandlers = new Map<string, Set<OxyEventHandler>>();

export function useOxyEvent(event: string, handler: OxyEventHandler): void {
  useEffect(() => {
    let set = oxyEventHandlers.get(event);
    if (!set) {
      set = new Set();
      oxyEventHandlers.set(event, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }, [event, handler]);
}

/** Test helper: fire a fake server-pushed event at all registered handlers. */
export function __emitOxyEvent(event: string, payload: unknown): void {
  for (const handler of [...(oxyEventHandlers.get(event) ?? [])]) handler(payload);
}

/* -------------------------------------------------------------------------- */
/*  Device notifications — the shared expo-notifications adapter              */
/* -------------------------------------------------------------------------- */

/**
 * `@oxy.so/services` owns the ONE `expo-notifications` adapter in the ecosystem,
 * and its behaviour — the native-only guard, the EXPO-token rule, the one-shot
 * foreground latch, the permission short-circuits — is tested in that package.
 *
 * Stubbing it here is therefore not a convenience: it is what keeps Commons'
 * tests about COMMONS policy (which payload earns a banner, what a tap may do,
 * when a registration may leave the device) instead of re-testing the SDK.
 *
 * The defaults describe a granted Android install — the state every Commons push
 * path is written for. A test that needs another state sets it explicitly.
 */
export type ForegroundPresentation = 'show' | 'suppress';

/** The Expo push token shape the adapter mints; shared so assertions match. */
export const __EXPO_PUSH_TOKEN = 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]';

export const pushTokenPlatform = jest.fn<PushTokenPlatform | null, []>(() => 'android');

export const hasNotificationPermission = jest.fn<Promise<boolean>, []>(async () => true);

export const requestNotificationPermission = jest.fn<Promise<boolean>, []>(async () => true);

export const getExpoPushToken = jest.fn<Promise<string | null>, []>(async () => __EXPO_PUSH_TOKEN);

export const takeLaunchNotificationData = jest.fn<Promise<unknown>, []>(async () => null);

/**
 * Android channel creation. Recorded so a test can pin that the vault creates
 * the channel the API sends on BEFORE it registers a token — Android 8+ drops a
 * notification whose channel does not exist, with no error on either side.
 */
export const ensureNotificationChannel = jest.fn<
  Promise<boolean>,
  [{ id: string; name: string; description?: string; importance?: 'default' | 'high' }]
>(async () => true);

/** The decision function the foreground install was last handed, if any. */
let foregroundDecision: ((data: unknown) => ForegroundPresentation) | null = null;

export const installForegroundNotificationHandler = jest.fn<
  Promise<boolean>,
  [(data: unknown) => ForegroundPresentation]
>(async (decide) => {
  foregroundDecision = decide;
  return true;
});

/**
 * The presentation policy the app handed the adapter.
 *
 * Throws rather than returning null when nothing was installed: a test that
 * reaches for the policy has already asserted the install happened, and a silent
 * null would turn that into a confusing "cannot read property of null".
 */
export function __getForegroundDecision(): (data: unknown) => ForegroundPresentation {
  if (!foregroundDecision) {
    throw new Error('no foreground notification decision was installed');
  }
  return foregroundDecision;
}

/** The handle every `subscribeToNotificationResponses` call resolves. */
export const __notificationUnsubscribe = jest.fn<void, []>();

/** The tap listener the app last subscribed with, if any. */
let notificationResponseListener: ((data: unknown) => void) | null = null;

export const subscribeToNotificationResponses = jest.fn<
  Promise<() => void>,
  [(data: unknown) => void]
>(async (listener) => {
  notificationResponseListener = listener;
  return __notificationUnsubscribe;
});

/** Test helper: deliver a notification TAP to the subscribed listener. */
export function __emitNotificationResponse(data: unknown): void {
  if (!notificationResponseListener) {
    throw new Error('no notification response listener is subscribed');
  }
  notificationResponseListener(data);
}

/** Whether a tap listener is currently subscribed (for await-the-subscribe waits). */
export function __hasNotificationResponseListener(): boolean {
  return notificationResponseListener !== null;
}

export function __resetNotificationAdapter(): void {
  foregroundDecision = null;
  notificationResponseListener = null;
  pushTokenPlatform.mockReset().mockReturnValue('android');
  hasNotificationPermission.mockReset().mockResolvedValue(true);
  requestNotificationPermission.mockReset().mockResolvedValue(true);
  getExpoPushToken.mockReset().mockResolvedValue(__EXPO_PUSH_TOKEN);
  takeLaunchNotificationData.mockReset().mockResolvedValue(null);
  __notificationUnsubscribe.mockReset();
  ensureNotificationChannel.mockReset().mockResolvedValue(true);
  installForegroundNotificationHandler.mockReset().mockImplementation(async (decide) => {
    foregroundDecision = decide;
    return true;
  });
  subscribeToNotificationResponses.mockReset().mockImplementation(async (listener) => {
    notificationResponseListener = listener;
    return __notificationUnsubscribe;
  });
}

/** Draws nothing: no test account has a Terms notice to see. */
export function TermsNoticeBanner() {
  return null;
}
