import type { CampaignAttribution } from '@oxy.so/contracts';
import type {
  StartNativeOAuthSignInOptions,
  NativeOAuthSignInResult,
} from '../oauth/nativeAuthTransport';
import type { ReactNode } from 'react';
import type { LoginSessionResult } from '@oxy.so/contracts';
import type {
  OxyServices,
  User,
  SessionLoginResponse,
  AccountNode,
  CreateAccountInput,
  ClientSession,
  ApiError,
  DeleteAccountProof,
} from '@oxy.so/core';
import type {
  AccountDialogController,
  AccountDialogView,
  SessionClient,
  SessionMode,
} from '@oxy.so/core/session';
import type { UseFollowHook } from '../hooks/useFollow.types';
import type { PlatformSetupAuthStateStore, SetupSignInContext } from '../session/setupSignIn';
import type { useLanguageManagement } from '../hooks/useLanguageManagement';
import type { RouteName } from '../navigation/routes';
import type { StartWebOAuthSignInOptions } from '../oauth/browserAuthTransport';
import type { OAuthConsentResult, RequestOAuthConsentOptions } from '../oauth/explicitOAuthConsent';
import type { WebAuthMode, WebOAuthSignInResult } from '../oauth/types';
import type { StorageInterface } from '../utils/storageHelpers';

/**
 * The outcome of `logout()`. It never rejects: a caller reads this instead.
 *
 *  - `signed-out` — the server confirmed the sign-out, or the session was
 *    already invalid and was cleaned up locally. Either way, this device no
 *    longer holds it.
 *  - `failed` — the revocation did not go through (typically no connection).
 *    The session is still installed on this device, and nothing about the
 *    outcome may be presented as revoked. The error is also reported through
 *    the provider's `onError`, as before.
 *  - `requested` — a platform holds the session (a session host, ADR 0058): the
 *    sign-out was handed to the platform, which decides whether to ask. The
 *    outcome arrives as the session changes; nothing is signed out yet.
 */
export type LogoutResult =
  { status: 'signed-out' } | { status: 'failed'; error: unknown } | { status: 'requested' };

export interface OxyContextState {
  user: User | null;
  sessions: ClientSession[];
  activeSessionId: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isTokenReady: boolean;
  hasAccessToken: boolean;
  /**
   * False while a known bearer subject differs from the projected user. Bearers without `userId` or `id` claims, including opaque or sub-only
   * tokens, retain their existing behavior. This is a render snapshot, not a
   * synchronous guard for callbacks retained across a session transition.
   */
  canUsePrivateApi: boolean;
  /** True while auth, the bearer or a known account mismatch is resolving. */
  isPrivateApiPending: boolean;
  /**
   * Whether the initial auth determination has concluded.
   *
   * `false` from mount until the FIRST device-first cold boot resolves —
   * during that window `isAuthenticated: false` is UNDETERMINED, not a
   * definitive "logged out". Flips to `true` exactly once the boot concludes
   * (a session was committed OR none exists) and never reverts. Consumers should
   * defer their first auth-dependent fetch until this is `true` so a cold-boot
   * web reload with an existing session does not fetch anonymous data.
   */
  isAuthResolved: boolean;
  isStorageReady: boolean;
  /**
   * Who owns this provider's session (see `OxyProviderProps.sessionMode`).
   *
   * `'account'` — the device's active account; any app on the device can switch
   * it and this client follows. `'identity'` — the owner of the local primary
   * identity key, permanently: a sibling app's account switch never changes this
   * client's user or bearer, and every account-graph mutation
   * (`switchToAccount` / `switchSession`) rejects with `IdentityBoundSessionError`
   * while `accounts` stays empty and the account dialog never opens.
   */
  sessionMode: SessionMode;
  /** How web third-party sign-in reaches the IdP (see `OxyProviderProps.webAuthMode`). */
  webAuthMode: WebAuthMode;
  error: string | null;
  /**
   * Active UI locale (`language-REGION`): the platform's preferred language where
   * a session host names it (ADR 0058 R11), else the account's primary locale
   * when signed in, else the guest/device locale.
   */
  currentLanguage: string;
  isLanguageReady: boolean;
  /**
   * Whether the app's language is known without the session: on a session host
   * (ADR 0058) that names the platform's preferred languages (R11), or whose
   * snapshot carries the account's languages (R10) or says nobody is signed in,
   * from the first render. The language bridge then waits for neither the token
   * nor a profile read (ADR 0022). Always `false` where this SDK holds the
   * session itself.
   */
  isAccountLanguageKnown: boolean;
  campaignAttribution?: CampaignAttribution;
  /** Ordered account locales (primary first) when signed in, or the single guest override when signed out. */
  currentLanguages: string[];
  currentLanguageMetadata: ReturnType<typeof useLanguageManagement>['metadata'];
  currentLanguageName: string;
  currentNativeLanguageName: string;

  hasIdentity: () => Promise<boolean>;
  getPublicKey: () => Promise<string | null>;

  signIn: (publicKey: string, deviceName?: string) => Promise<User>;

  revokeSuspiciousSignIn: () => Promise<void>;
  /**
   * Commit a session a first-party sign-in minted on THIS origin — an OAuth
   * code exchange, an email code or link, a password, a sign-up — as the
   * active one.
   */
  handleWebSession: (
    session: SessionLoginResponse | LoginSessionResult,
    /**
     * How the sign-in happened, handed to a platform's setup store
     * (`authStateStore`) with the credential, and to no other store
     * (`SetupSignInContext`).
     */
    setup?: SetupSignInContext,
  ) => Promise<void>;

  /**
   * Run a WEB third-party OAuth sign-in (authorization code + PKCE) end to end
   * using this provider's `webAuthMode`, and commit the resulting session.
   *
   * This is the shared operation `OxySignInButton` delegates to; RPs that ship
   * their own button call it directly and never implement popup listeners, a
   * token exchange, or `state` validation themselves. Returns a typed result —
   * closing the popup and running out of time are values, not exceptions.
   *
   * In popup mode the window MUST be opened during the user's click: either
   * call this synchronously from the press handler (it opens one itself), or
   * call `openOAuthPopup()` there and pass the handle as `popup`.
   *
   * No-op outside a browser and in `sessionMode: 'identity'`, both of which
   * resolve to `{ status: 'unsupported' }`.
   */
  /** Native SDK finalizer; call only from an explicit user gesture. */
  startNativeOAuthSignIn: (
    options: StartNativeOAuthSignInOptions,
  ) => Promise<NativeOAuthSignInResult>;

  startWebOAuthSignIn: (options: StartWebOAuthSignInOptions) => Promise<WebOAuthSignInResult>;

  /**
   * Ask the already-authenticated user for explicit OAuth consent to exact
   * external application scopes. Own Oxy apps do not use this operation.
   * Must be called from a user gesture. Works on web and
   * native and commits only a callback bound to the same user, state, PKCE pair
   * and byte-exact redirect URI.
   */
  requestOAuthConsent: (options: RequestOAuthConsentOptions) => Promise<OAuthConsentResult>;

  logout: (targetSessionId?: string) => Promise<LogoutResult>;
  /**
   * Delete the signed-in account for good, and end its session here. Rejects
   * when the server did not delete it. Once it did, nothing of the account's
   * session is left in this app, in whichever order the server's sign-out and
   * its answer arrived, and any other account on the device stays signed in.
   * Do not call `logout()` after it: that signs out whoever is active by then.
   *
   * `onGone` runs as soon as the server says the account is deleted, before its
   * session here has been ended.
   */
  deleteAccount: (
    confirmText: string,
    proof: DeleteAccountProof,
    onGone?: () => void,
  ) => Promise<void>;
  logoutAll: () => Promise<void>;
  switchSession: (sessionId: string) => Promise<User>;
  /** The same operation as `logout(sessionId)`, with the same {@link LogoutResult}. */
  removeSession: (sessionId: string) => Promise<LogoutResult>;
  refreshSessions: () => Promise<void>;
  setLanguage: (languageId: string) => Promise<void>;
  setLanguages: (languageIds: readonly string[]) => Promise<void>;
  getDeviceSessions: () => Promise<
    Array<{
      sessionId: string;
      deviceId: string;
      deviceName?: string;
      lastActive?: string;
      expiresAt?: string;
    }>
  >;
  logoutAllDeviceSessions: () => Promise<void>;
  updateDeviceName: (deviceName: string) => Promise<void>;
  clearSessionState: () => Promise<void>;
  clearAllAccountData: () => Promise<void>;
  storageKeyPrefix: string;
  clientId: string | null;
  oxyServices: OxyServices;
  /**
   * Server-authoritative device session client. `null` before an `OxyProvider`
   * is mounted, and on a session host (ADR 0058), where the device is the
   * platform's.
   */
  sessionClient: SessionClient | null;
  /**
   * Subscribe to a named server-pushed socket event when the provider's socket
   * is not `sessionClient`'s (a session host's user socket). `useOxyEvent`
   * reads it; apps use `useOxyEvent`.
   */
  onServerEvent?: (event: string, listener: (payload: unknown) => void) => () => void;
  useFollow?: UseFollowHook;
  showBottomSheet?: (
    screenOrConfig: RouteName | { screen: RouteName; props?: Record<string, unknown> },
  ) => void;
  openAvatarPicker: () => void;

  accountDialogController: AccountDialogController | null;
  isAccountDialogOpen: boolean;
  openAccountDialog: (view?: AccountDialogView) => void;
  closeAccountDialog: () => void;

  accounts: AccountNode[];
  switchToAccount: (accountId: string) => Promise<void>;
  refreshAccounts: () => Promise<void>;
  createAccount: (data: CreateAccountInput) => Promise<AccountNode>;
}

export interface OxyRuntimeProviderProps {
  legacyLanguageKeys?: readonly string[];
  captureCampaignAttribution?: boolean;
  children: ReactNode;
  oxyServices?: OxyServices;
  baseURL?: string;
  authWebUrl?: string;
  authRedirectUri?: string;
  /**
   * Authorize endpoint override for web "Sign in with Oxy". Defaults to the
   * production Oxy IdP when unset; a local/staging deployment points it at its
   * own IdP so sign-in never reaches production `auth.oxy.so`.
   */
  authorizeBaseUrl?: string;
  storageKeyPrefix?: string;
  clientId?: string;
  /**
   * Who owns this provider's session. See `OxyProviderProps.sessionMode` for the
   * full contract.
   * @default 'account'
   */
  sessionMode?: SessionMode;
  /**
   * Transport for WEB third-party sign-in. See `OxyProviderProps.webAuthMode`.
   * @default 'popup'
   */
  webAuthMode?: WebAuthMode;
  /**
   * Let NATIVE background code (a home-screen widget's WorkManager worker, a sync
   * job) authenticate while the app process is dead and there is no JS runtime.
   *
   * With this on, the SDK provisions a purpose-built background credential
   * whenever the app runs and stores it where `so.oxy.session.OxyBackgroundSession`
   * can read it; Kotlin then exchanges it for a short access token on demand. The
   * app writes no session code — this prop is the whole integration.
   *
   * OFF by default, because a credential that nobody needs is exposure that
   * nobody needs. Turn it on only in an app that actually has background code to
   * authenticate. Android-only today; inert on web and iOS.
   *
   * The credential cannot create a session (only the running app can provision
   * one), cannot rotate or otherwise disturb the app's own device credential, and
   * is re-authorized server-side on every use so it can never outlive a sign-out.
   * It does NOT reduce authority: the token it mints is a full user access token,
   * exactly like the device credential's.
   *
   * @default false
   */
  backgroundSession?: boolean;
  onAuthStateChange?: (user: User | null) => void;
  onError?: (error: ApiError) => void;
  /** Storage instance owned by the public provider; internal composition seam. */
  platformStorage?: StorageInterface | null;
  /** See `OxyProviderProps.authStateStore`. Read once, at mount. */
  authStateStore?: PlatformSetupAuthStateStore;
}

/** Internal commit input — session plus zero-cookie device credential. */
export interface CommitInput {
  sessionId: string;
  accessToken?: string;
  deviceId?: string;
  deviceSecret?: string;
  expiresAt?: string;
  userId?: string;
  user?: { id: string; username?: string; avatar?: string };
  /** State returned with a device-token mint, avoiding an immediate REST reread. */
  deviceState?: import('@oxy.so/contracts').DeviceSessionState;
}
