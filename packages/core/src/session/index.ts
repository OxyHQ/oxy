/**
 * `@oxy.so/core/session` — the device-first session machinery.
 *
 * The multi-account `SessionClient`, the headless account dialog, the persisted
 * auth-state stores, the token re-mint handler and scheduler, and the cold
 * boot. `@oxy.so/services` builds `OxyProvider` on it; an app that only calls
 * the API with a token it already has never needs it.
 */

// Session code reaches the identity key (identity-bound sessions), so the
// `getRandomValues` shim goes first. Only the shim: the global `Buffer` of
// `../crypto/polyfill` would put `buffer` (~10 KiB gzip) on every page drawn
// with no React that reads the session (see `../crypto/randomPolyfill`).
import '../crypto/randomPolyfill';

export { DeviceManager } from '../utils/deviceManager';
export type { DeviceFingerprint, StoredDeviceInfo } from '../utils/deviceManager';

// ---------------------------------------------------------------------------
// Session sync (device-scoped multi-account session client)
// ---------------------------------------------------------------------------
export { SessionClient } from './SessionClient';
export type {
  TokenTransport,
  SessionClientHost,
  SessionClientOptions,
  DeviceCredential,
  SessionStateOrigin,
} from './SessionClient';
// Injectable for tests/specialized hosts; ordinary consumers use core's lazy
// transport and do not pull socket.io-client into their initial module graph.
export type { SocketIOFactory, MinimalSocket } from './socketLoader';
// The user socket of a session a platform holds (ADR 0058): bearer-only, the
// `user:<id>` room, no device state.
export { createUserEventSocket } from './userEventSocket';
export type { UserEventSocket, UserEventSocketOptions } from './userEventSocket';

// Shared SessionClient integration layer: the host adapter, the pure
// DeviceSessionState projection helpers, and the client factory are defined
// ONCE here so every `@oxy.so/services` platform variant reuses them instead of
// duplicating a local copy. Each consumer supplies its own `TokenTransport`
// (native vs. web mint strategies differ) to `createSessionClient`.
export { createSessionClientHost } from './sessionClientHost';
export { createSessionClient } from './createSessionClient';
export {
  deviceStateToClientSessions,
  activeSessionIdOf,
  activeUserOf,
  accountIdsOf,
} from './projectSessionState';

// Pure projections over the device DIRECTORY (`GET /session/device/directory`,
// ADR 0002) — the read model that keeps the actor (the human who authenticated)
// and the subject (the account being acted as) apart. The flat
// `DeviceSessionState` collapses them into one row, so it can neither tell
// "signed in as an org" from "a person operating that org" nor hold two people
// reaching the same org on one device.
// `canActivateContext` is the switchability question — `available` alone, never
// composed with `onDevice`, which is a different fact in both directions.
// `projectDevicePrincipals` is the switcher's shape: people, each with what
// they may become. Grouped rather than flat because the same organization
// reached through two people is TWO rows under two humans, which a list keyed
// by account cannot say.
export {
  canActivateContext,
  directoryDisplayName,
  directoryHandle,
  projectDevicePrincipals,
  resolveActiveContext,
  resolveDeviceContext,
} from './deviceDirectory';
export type {
  DeviceContext,
  DeviceContextActor,
  DeviceContextSubject,
  DevicePrincipalGroup,
} from './deviceDirectory';

// The switcher's RENDER model over that projection — names, handles and avatar
// URLs resolved once. Shared by `@oxy.so/services`' account dialog and the
// auth.oxy.so chooser so the two cannot drift, the same reason the flat
// projection lived here before it.
export { buildSwitcherRows, showsPrincipalHeaders } from './deviceSwitcherRows';
export { deviceComparisonCode } from './deviceComparisonCode';
export type {
  ResolveAvatarUrl,
  SwitcherContextRow,
  SwitcherPrincipalRow,
} from './deviceSwitcherRows';

// The switch-target predicates over the account GRAPH — a list of accounts to
// manage, not the device's list of identities to become (that is the directory
// above). `isSwitchTargetAccount` is the structural half ("is this kind
// switchable at all?"); `canSwitchIntoAccount` adds the caller's
// `account:act_as` permission. Exported so the surfaces that render
// `AccountNode`s — the Console workspace switcher, managed-accounts rows — ask
// the SAME questions instead of testing a kind literal.
export {
  isSwitchTargetAccount,
  canSwitchIntoAccount,
} from './accountSwitchTargets';

// The service/agent counterpart to the human switch predicates above. Kept on
// its own semantic seam because `bot` is delegable but never human-switchable.
export { resolveAccountDelegationAccess } from './accountDelegationAccess';
export type {
  AccountDelegationAccess,
  AccountDelegationNode,
} from './accountDelegationAccess';

// Headless controller for the unified account dialog. Framework-agnostic
// state machine + subscribe/getSnapshot store (bind via `useSyncExternalStore`)
// — sign-in runs through `oxy.auth` (email, password, authenticator, the
// Commons QR / same-device Commons identity). Reuses `SessionClient.switchAccount` /
// `oxy.accounts.actAs` for the uniform switch.
export {
  AccountDialogController,
  createAccountDialogController,
} from './accountDialogController';
export type {
  AccountDialogControllerOptions,
  AccountDialogSnapshot,
  AccountDialogView,
  CommonsAvailability,
  ContextChoiceOutcome,
  SignInFailureReason,
  SignInFlowPhase,
  SignInFlowState,
  SignInProgress,
} from './accountDialogController';

// ---------------------------------------------------------------------------
// Device-first session machinery (zero-cookie transport).
// Persisted auth-state store, the unified re-mint handler + scheduler, and the
// cold-boot runner. Built ON the `runColdBoot` primitive + `SessionClient`. The
// device credential is `deviceId` + `deviceSecret`; the access token is re-minted
// via `POST /session/device/token`.
// ---------------------------------------------------------------------------
export {
  createWebAuthStateStore,
  createNativeAuthStateStore,
  createMemoryAuthStateStore,
  nativeSessionItemNames,
  AUTH_STATE_STORAGE_KEY,
  AUTH_STATE_TOKEN_STORAGE_KEY,
  AUTOMATIC_IDENTITY_SIGNIN_SUPPRESSED_KEY,
} from './authStateStore';
export type {
  PersistedAuthState,
  AuthStateStore,
  AuthStateWriteGuard,
  NativeKeyValueStorage,
} from './authStateStore';

// The shared NATIVE DeviceSession credential — how several official apps on one
// device end up on ONE `DeviceSession` and therefore one active context. It is an
// ordinary revocable `deviceId` + `deviceSecret`, deliberately NOT the
// Commons private identity key: an app that only needs a session must never be
// handed the key that signs identity approvals.
export {
  createSharedMirroringAuthStateStore,
  decideSharedDeviceJoin,
  decideSharedDevicePublish,
  normalizeSharedDeviceSessionRead,
  publishProvenDeviceCredential,
  readLocalDeviceCredential,
} from './sharedDeviceCredential';
export type {
  SharedDeviceCredential,
  SharedDeviceCredentialRead,
  SharedDeviceCredentialStore,
  SharedDeviceJoinDecision,
  SharedDeviceJoinSkipReason,
  SharedDevicePublishDecision,
  SharedDevicePublishOutcome,
  SharedDevicePublishSkipReason,
} from './sharedDeviceCredential';
// Where the shared device credential (and an app's own items) live on iOS:
// docs/identity/ios-keychain-access-groups.md, ADR 0062.
export {
  KeychainAccessUnavailableError,
  keychainAccessGroupValue,
  ownKeychainItemPlan,
  readThroughPlan,
  deleteThroughPlan,
  resolveKeychainAccess,
  // Reads one item of the SHARED group without ever prompting (R5-9, R6-16):
  // any Oxy app can plant an `:auth` copy there, which expo-secure-store's own
  // read would answer with a Face ID prompt.
  readSharedWithoutInteraction,
} from '../utils/keychainAccessGroups';
export type {
  KeychainAccess,
  KeychainGroupOption,
  KeychainStoreLike,
  OwnKeychainItemNames,
} from '../utils/keychainAccessGroups';

// Identity-bound sessions (the identity vault). The pin is the durable
// `{publicKey, accountId}` binding between this device's PRIMARY identity key
// and the account it authenticates as; it is what keeps such a client from
// following the device's mutable `activeAccountId`.
export {
  createWebIdentityPinStore,
  createNativeIdentityPinStore,
  createMemoryIdentityPinStore,
  identityPinMatches,
  IDENTITY_PIN_STORAGE_KEY,
} from './identityPin';
export type { IdentityPin, IdentityPinStore } from './identityPin';
export {
  resolveIdentityPin,
  establishIdentitySession,
} from './identitySession';
export type {
  IdentityBinding,
  IdentityRequestOptions,
  EstablishedIdentitySession,
} from './identitySession';
export {
  refreshPersistedSession,
  refreshDeviceSecretArm,
  createAuthRefreshHandler,
  installAuthRefreshHandler,
  startTokenRefreshScheduler,
  TOKEN_REFRESH_LEAD_MS,
} from './refresh';
export type { RefreshDeps, TokenRefreshSchedulerHandle, DeviceSecretMintOutcome } from './refresh';

// The TokenTransport every SessionClient host uses: converge the bearer on the
// device's active account through the ONE shared refresh single-flight.
export { createTokenTransport } from './tokenTransport';

export { runSessionColdBoot } from '../boot/sessionColdBoot';
export type {
  RunSessionColdBootOptions,
  SessionMode,
  SignedOutReason,
  DeviceBootSession,
} from '../boot/sessionColdBoot';

// The provider cold boot around `runSessionColdBoot`: classification, the
// cached paint and its background check, the OAuth return leg, the deadlines.
// `@oxy.so/services` injects its platform parts; a React-free web host runs it
// with the web defaults.
export { runWebSessionColdBoot } from '../boot/webSessionColdBoot';
export type {
  RunWebSessionColdBootOptions,
  SessionColdBootCommitInput,
  SessionColdBootLogger,
  SessionColdBootPlatform,
  SessionLane,
} from '../boot/webSessionColdBoot';

// The session of a web page without React: the same device credential,
// cold boot and refresh as `OxyProvider` on the web, as a plain object.
export { createWebSession } from './webSession';
export type {
  WebSession,
  WebSessionOptions,
  WebSessionSnapshot,
  WebSessionStatus,
} from './webSession';
// What a page reads before its first draw, with no network, and the loader of
// the session itself: a page's first load holds only these.
export {
  peekWebSession,
  loadWebSession,
  saveWebSessionAccountSummary,
  WEB_SESSION_ACCOUNT_STORAGE_KEY,
} from './webSessionPeek';
export type {
  WebSessionPeek,
  WebSessionAccountSummary,
  WebSessionAccountProfile,
} from './webSessionPeek';

// The registry's lane for an app (`device` or `oauth`); the cold boot asks it
// before any stored credential is used.
export {
  classifyApplicationSessionLane,
  resolveApplicationSessionLane,
} from './applicationSessionLane';

export { runColdBoot } from '../utils/coldBoot';
export type {
  ColdBootStep,
  ColdBootStepResult,
  ColdBootSession,
  ColdBootSkip,
  ColdBootOutcome,
  RunColdBootOptions,
} from '../utils/coldBoot';
