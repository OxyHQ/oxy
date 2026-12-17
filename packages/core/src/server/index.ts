/**
 * @oxy.so/core/server — Server-only utilities for Oxy backends
 *
 * This subpath export provides Express middleware and Node.js-specific
 * utilities that are not available in React Native or browser environments.
 *
 * One `OxyServer` per process, authenticated as the backend's own workload
 * (ADR 0026/0049 — no api key, no client secret):
 *
 * @example
 * ```ts
 * import {
 *   OxyServer,
 *   createOxyAuthMiddleware,
 *   createOxyCors,
 *   createOxyRateLimit,
 *   createOxySecurityHeaders,
 *   oxyTrustProxy,
 * } from '@oxy.so/core/server';
 *
 * export const oxy = new OxyServer({
 *   baseURL: process.env.OXY_API_URL ?? 'https://api.oxy.so',
 *   applicationId: process.env.OXY_APPLICATION_ID,
 *   serviceIdentity: 'when-anonymous',
 * });
 *
 * app.set('trust proxy', oxyTrustProxy);
 * app.use(createOxySecurityHeaders(), createOxyCors({ appOrigins }));
 * app.use(createOxyRateLimit(oxy, { store: redisStore }));
 * app.use('/api', createOxyAuthMiddleware(oxy));
 *
 * // As the person behind the request, never on the shared client:
 * const node = await oxy.withUser(req, (user) => user.accounts.get(accountId));
 * ```
 */

// The backend client: OxyServices plus the service-token lane, middleware,
// account events and the service-only namespace methods.
export {
  OxyServer,
  ServiceCredentialMismatchError,
  ANONYMOUS_SERVICE_TOKEN_RETRY_MS,
  DEFAULT_SERVICE_TOKEN_AUDIENCE,
} from './OxyServer';
export type { OxyServerConfig, ServiceTokenAudience, ServiceTokenResponse } from './OxyServer';
// The requesting person: an isolated client bound to their bearer, and what
// they may do in an account or over an application (with typed outcomes).
export { OxyUserClient } from './userClient';
export type { OxyUserSource } from './userClient';
export { OxyAccessError, accessErrorStatus } from './callerAuthority';
export type { OxyAccessDenyStatus, OxyAccessErrorCode, OxyCallerRequest } from './callerAuthority';
export type {
  CallerAccessOptions,
  OxyAccountAccess,
  OxyApplicationAccess,
} from './callerAccess';
export {
  ServerAccountsApi,
  ServerAppsApi,
  ServerAgencyApi,
  ServerAppProfilesApi,
  ServerAssetsApi,
  ServerCivicApi,
  ServerLinkedAccountsApi,
  ServerNotificationsApi,
  ServerEthosApi,
  ServerReputationApi,
} from './namespaces';
export type { AppProfileSelfApi, AppProfileSelfPatch } from './namespaces';
export { ServerSafetyApi } from './safety';
export { ServerSessionApi } from './session';
export type { ServerSessionValidateOptions } from './session';
export {
  createOxyAliaMachineCredentialAuth,
  getOxyAliaMachineCredentialBearer,
  isOxyAliaMachinePrincipal,
  OXY_ALIA_RESOURCE_APPLICATION_ID,
  OXY_ALIA_MACHINE_SCOPES,
} from './aliaMachineCredential';
export type {
  AliaMachineCredentialIntrospection,
  OxyAliaMachinePrincipal,
  OxyAliaMachineRequest,
  OxyAliaMachineCredentialHost,
} from './aliaMachineCredential';
export type {
  CapabilityTicketGrant,
  CapabilityTicketIntrospection,
  CreateExecutionAuthorizationInput,
  ServiceCallOptions,
  ServiceCapabilityCatalog,
  ServiceUploadBody,
  ServiceUploadDescription,
} from './namespaces';
export {
  OxyAccountEventError,
  OXY_ACCOUNT_DELETED_EVENT_URI,
  OXY_PROFILE_UPDATED_EVENT_URI,
} from './middleware';
// Application roles: the app's own permissions, held by people, decided in Oxy.
export {
  APP_PERMISSIONS_CACHE_TTL_MS,
  OxyAppPermissionError,
  appPermissionErrorStatus,
} from './appPermissions';
export type {
  AppPermissionsOptions,
  AppPermissionsSource,
  OxyMcpCallerRequest,
  OxyAppPermissionDenyStatus,
  OxyAppPermissionErrorCode,
  OxyAppPermissions,
  RequireAppPermissionOptions,
} from './appPermissions';
export type {
  AuthMiddlewareOptions,
  OxyAccountDeletedEvent,
  OxyAccountEvent,
  OxyAccountEventFeedItem,
  OxyAccountEventFeedPage,
  OxyAccountEventsList,
  OxyAccountEventType,
  OxyAccountEventTypedFeedPage,
  OxyAnyAccountEvent,
  OxyProfileUpdatedEvent,
  OxyProfileUpdatedFeedItem,
  OxyMiddleware,
  RequireAccessOptions,
  ServiceActingAsVerification,
  ServiceApp,
  VerifyAccountEventOptions,
} from './middleware';
export {
  createOptionalOxyAuth,
  createOxyAuthMiddleware,
  getOxyActor,
  getOxyDeviceId,
  getOxyAuthRefusal,
  getOxyBillingPrincipal,
  getOxyDelegatedUserId,
  getOxyRequestAttribution,
  getOxyUserId,
  getRequiredOxyBillingPrincipal,
  getRequiredOxyUserId,
  isOxyAuthenticated,
  requireOxyAuth,
  OXY_SERVICE_ENVIRONMENTS,
} from './auth';
export type { OxyAuthHost } from './auth';
export type {
  OxyAuthenticatedRequest,
  OxyAuthRefusal,
  OxyAuthMiddlewareOptions,
  OxyAuthRequest,
  OxyBillingPrincipal,
  OxyRequestAttribution,
  OxyRequestUser,
  OxyServiceActingAsContext,
  OxyServiceAppContext,
  OxyServiceEnvironment,
} from './auth';
export { createOxyRateLimit } from './rateLimit';
export type { OxyRateLimitOptions } from './rateLimit';

// The real client address behind the ALB and, for a proxied hostname,
// Cloudflare: `app.set('trust proxy', oxyTrustProxy)` (Node-only).
export {
  CLOUDFLARE_IPV4_RANGES,
  CLOUDFLARE_IPV6_RANGES,
  isCloudflareAddress,
  isPrivateProxyAddress,
  oxyTrustProxy,
  resolveClientIp,
} from './clientIp';

// SSRF-safe upstream fetch + URL validation (Node-only).
export {
  assertSafePublicUrl,
  isBlockedIp,
  safeFetch,
  SsrfRejection,
  UpstreamError,
  ALLOWED_PORTS,
  ALLOWED_PROTOCOLS,
  BLOCKED_HOSTNAMES,
  DEFAULT_USER_AGENT,
  DNS_LOOKUP_TIMEOUT_MS,
  MAX_REDIRECTS,
  MAX_URL_LENGTH,
  UPSTREAM_HEADERS_TIMEOUT_MS,
} from './safeFetch';
export type {
  SafeFetchOptions,
  SafeFetchResult,
  SsrfCheckFail,
  SsrfCheckOk,
  SsrfCheckResult,
} from './safeFetch';
// Its body half: a byte cap and a whole-body deadline for every read (Node-only).
export { readResponseBody, readResponseJson } from './readResponseBody';
export type {
  ReadResponseBodyOptions,
  ReadResponseBodyResult,
  ReadResponseJsonResult,
} from './readResponseBody';
// Waiting no longer than a deadline for work that can only be abandoned (Node-only).
export { withDeadline } from './deadline';
export type { DeadlineOptions, DeadlineResult } from './deadline';

// Receiving Oxy's file events (ADR 0043 D9): signature + replay window.
export {
  FILE_EVENT_DEFAULT_TOLERANCE_SECONDS,
  FILE_EVENT_SIGNATURE_HEADER,
  FILE_EVENT_TYPES,
  FileEventVerificationError,
  verifyFileEventSignature,
} from './fileEvents';
export type { FileEvent, FileEventType, FileWebhookChallenge } from './fileEvents';
// Authorizing a play session's content key (ADR 0043 stage 4c), same signature.
export {
  STREAM_KEY_AUTHORIZATION_EVENT_TYPE,
  StreamKeyAuthorizationVerificationError,
  verifyStreamKeyAuthorization,
} from './streamKeyAuthorization';
export type {
  StreamKeyAuthorizationAnswer,
  StreamKeyAuthorizationRequest,
} from './streamKeyAuthorization';
// Answering Oxy's file holders query (the retention pass's cache step), same signature.
export {
  FILE_HOLDERS_QUERY_EVENT_TYPE,
  FILE_HOLDERS_QUERY_MAX_IDS,
  FILE_HOLDERS_QUERY_NAMESPACES,
  FileHoldersQueryVerificationError,
  verifyFileHoldersQuery,
} from './fileHoldersQuery';
export type {
  FileHoldersAnswer,
  FileHoldersQuery,
  FileHoldersQueryNamespace,
} from './fileHoldersQuery';
export { LargeUploadFailedError } from './largeUpload';
export type {
  LargeServiceUploadOptions,
  LargeServiceUploadResult,
  LargeUploadProgressEvent,
  LargeUploadSession,
  LargeUploadSource,
} from './largeUpload';

// Strict CORS allowlist (Oxy apex family + explicit app origins).
export { createOxyCors, createOxyOriginCheck, createOxySocketCors } from './cors';
export type { OxyCorsOptions, OxySocketCorsOptions, OxySocketHandshakeRequest } from './cors';

// Shared Helmet + Content-Security-Policy baseline (Cloudflare Insights beacon,
// Oxy API/CDN origins) with additive, per-app extensions.
//
// `extractInlineScripts` / `inlineScriptCspHash` / `cspSourcesFor` are exported
// so a post-deploy gate can ask the SERVED document and the SERVED policy the
// same questions `buildOxyPagesHeaders` asked the built ones. A gate that
// re-implemented the scan or the parse would be testing its own copy, and would
// agree with a broken original.
export {
  buildOxyCspDirectives,
  buildOxyPagesHeaders,
  createOxySecurityHeaders,
  cspSourcesFor,
  extractInlineScripts,
  formatOxyCspPolicy,
  inlineScriptCspHash,
  OXY_CROSS_ORIGIN_OPENER_POLICY,
  OXY_CSP_BASELINE,
  OXY_FILES_UPLOAD_ORIGIN,
} from './securityHeaders';
export type {
  OxyCspDirective,
  OxyCspExtensions,
  OxyPagesHeadersOptions,
  OxySecurityHeadersOptions,
} from './securityHeaders';

export {
  CapabilityTicketError,
  createCapabilityTicketMiddleware,
  inputSatisfiesCapabilityLimits,
  issueCapabilityTicket,
  readCapabilityAuthorization,
  verifyCapabilityTicket,
} from './capabilityTicket';
export type {
  AsyncCapabilityTicketVerificationOptions,
  CapabilityTicketKeyResolver,
  CapabilityTicketMiddlewareOptions,
  CapabilityTicketRequest,
  CapabilityTicketSigningOptions,
  CapabilityTicketVerificationOptions,
} from './capabilityTicket';

// The Oxy-published Ed25519 key set short-lived Oxy tokens are verified against.
export { createOxyJwksKeyResolver, JWKS_MAX_STALE_MS, OxyJwksUnavailableError } from './jwks';
export type { OxyJwksKeyResolverOptions } from './jwks';

// App assertions (ADR 0045): which Oxy app a request comes from.
export {
  OXY_APP_ASSERTION_DEFAULT_ISSUER,
  OxyAppAssertionError,
  OXY_APP_AUTHORITIES,
  oxyAppAssertionClaimsSchema,
  readAppAssertionHeader,
  readOxyAppAssertionKeyId,
  signOxyAppAssertion,
  verifyAppAssertion,
  verifyOxyAppAssertion,
} from './appAssertion';
export type {
  OxyAppAssertionClaims,
  OxyAppAssertionErrorCode,
  OxyAppAssertionSession,
  OxyAppAssertionVerificationOptions,
  OxyAppAuthority,
  VerifiedAppAssertion,
  VerifyAppAssertionOptions,
} from './appAssertion';

// Constant-time secret comparison.
export { verifySecret } from './verifySecret';
export { createLiveCapabilityTicketVerifier } from './liveCapabilityTicket';
export type { LiveCapabilityTicketVerifierOptions } from './liveCapabilityTicket';

// Cross-service user-invalidation signal: oxy-api publishes when identity
// changes, every consuming backend sweeps its caches instead of waiting out a TTL.
export {
  createOxyUserInvalidationHandler,
  publishOxyUserInvalidation,
} from './userInvalidation';
export type {
  OxyInvalidationPublisher,
  OxyUserInvalidationHandlerOptions,
} from './userInvalidation';
// The identity-key enumeration itself is platform-neutral (`src/utils/`) so the
// client namespaces and this Node-only subscriber sweep the SAME list — a second
// copy is what let `updateAccount` and `updateProfile` drift apart.
export {
  evictOxyIdentityCache,
  oxyUserByIdCacheKey,
  OXY_IDENTITY_CACHE_PREFIXES,
} from '../utils/identityCacheSweep';
export type { OxyIdentityCacheEvictor } from '../utils/identityCacheSweep';

// Registrable-apex (eTLD+1) derivation via the Public Suffix List — the SINGLE
// SOURCE OF TRUTH shared with the IdP worker and the client FAPI auto-detect.
// Pure host handling (no browser deps), so it is safe on the server subpath and
// lets `@oxy.so/api` derive `auth.<apex>` without duplicating PSL logic.
export { registrableApex } from '../utils/registrableApex';
export {
  isLoopbackOrigin,
  isOfficialWebOrigin,
  isAllowedDeviceJoinOrigin,
} from '../utils/officialOrigins';

export { createEcosystemTraffic } from './traffic';
export type { EcosystemTraffic, EcosystemTrafficOptions } from './traffic';
export { startEcosystemTraffic } from './startTraffic';
export type { StartEcosystemTrafficOptions } from './startTraffic';

export { observeNodeHttp, withoutNodeHttpObservation } from './trafficNodeHttp';

/**
 * Workload identity (ADR 0026): a first-party service asks Oxy for a service
 * token by proving what it IS, with no api key and no secret. Server-only, and
 * exported from this subpath rather than the root barrel because it reaches the
 * container credentials endpoint.
 */
export {
  attestWorkloadIdentity,
  canAttestWorkloadIdentity,
  requestWorkloadServiceToken,
} from './workloadIdentity';
export type {
  WorkloadAttestation,
  WorkloadServiceToken,
  WorkloadServiceTokenOptions,
} from './workloadIdentity';

export {
  OXY_SERVICE_TOKEN_MAX_LIFETIME_SECONDS,
  hasBoundedServiceTokenLifetime,
} from './serviceTokenLifetime';
export { signInAgentAccount } from './agentAccount';
export type { AgentAccountSigner } from './agentAccount';

export type { ReplayableRequestInit, ServiceClientOptions, ServiceHttpClient } from './OxyServer';
export type { WorkloadCredentials, WorkloadCredentialProvider } from './workloadIdentity';

export { OxyRequesterClient } from './requesterClient';
export type { ActingFor, RequesterProof } from './requesterContext';

export type { ExternalMcpMediaProof, ExternalMcpDocumentProof } from './externalMediaRequester';

/**
 * Firebase Cloud Messaging (FCM's HTTP v1 API, no `firebase-admin`): the one sender for pushes to
 * a Bloom app's Android devices, with the shared Firebase service account.
 */
export {
  BLOOM_NOTIFICATION_CHANNEL,
  createFcmSender,
  fcmData,
  readFirebaseServiceAccount,
} from './fcm';
export type {
  FcmNotification,
  FcmOutcome,
  FcmSender,
  FcmSenderOptions,
  FirebaseServiceAccount,
} from './fcm';
