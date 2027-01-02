import safetyRoutes from './routes/safety';
import supervisionRoutes from './routes/supervision';
import {
  initializePlatformInfrastructure,
  refreshInfrastructure,
  stopPlatformInfrastructure,
} from './services/platformInfrastructure.service';
import { shutdownTelemetry } from './telemetry';
import { routeMetricsMiddleware, stopRouteMetrics } from './middleware/routeMetrics';
import express from 'express';
import { oxyTrustProxy } from '@oxy.so/core/server';
import http from 'node:http';
import { count, ne, sql } from '@oxy.so/db/drizzle';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import profilesRouter from './routes/profiles';
import usersRouter from './routes/users';
import notificationsRouter from './routes/notifications.routes';
import sessionRouter from './routes/session';
import sessionDeviceRouter from './routes/sessionDevice';
import searchRoutes from './routes/search';
import {
  rateLimiter,
  serviceCredentialLimiter,
  authRateLimiter,
  userRateLimiter,
  federationServiceLimiter,
  cdnResolverLimiter,
  bruteForceProtection,
  securityHeaders,
} from './middleware/security';
import privacyRoutes from './routes/privacy';
import analyticsRoutes from './routes/analytics.routes';
import paymentRoutes from './routes/payment.routes';
import walletRoutes from './routes/wallet.routes';
import storeRoutes from './routes/store';
import stickerRoutes from './routes/stickers';
import locationSearchRoutes from './routes/locationSearch';
import authRoutes from './routes/auth';
import agentAuthRoutes from './routes/agentAuth';
import agentKeysRoutes from './routes/agentKeys';
import organizationIdentityKeyRoutes from './routes/organizationIdentityKey';
import accountSecurityRoutes from './routes/accountSecurity';
import resourceIntrospectionRoutes from './routes/resourceIntrospection';
import productCatalogueRoutes from './routes/productCatalogue';
import productAccessRoutes from './routes/productAccess';
import peableEventRoutes from './routes/peableEvents';
import {
  startPeablePersonalRuntime,
  stopPeablePersonalRuntime,
} from './services/peablePersonalRuntime.service';
import { registerOxyOneAccessCatalogue } from './services/oxyOneAccessRegistration.service';
import mcpOAuthRoutes, { mcpOAuthDiscoveryRouter } from './routes/mcpOAuth';
import assetRoutes from './routes/assets';
import cdnRoutes from './routes/cdn';
import storageRoutes from './routes/storage';
import applicationRoutes from './routes/applications';
import appAssertionRoutes from './routes/appAssertions';
import appInvitationRoutes from './routes/appInvitations';
import supportEmailRoutes from './routes/supportEmail';
import internalRoutes from './routes/internal';
import internalKaanaRoutes, { MAX_SETTLEMENT_BYTES } from './routes/internalKaana';
import internalKaanaIdentityRoutes, {
  MAX_IDENTITY_REQUEST_BYTES,
} from './routes/internalKaanaIdentity';
import accountEventRoutes from './routes/accountEvents';
import accountRoutes from './routes/accounts';
import organizationRoutes from './routes/organizations';
import familyRoutes from './routes/families';
import capabilityRoutes from './routes/capabilities';
import devicesRouter from './routes/devices';
import securityRoutes from './routes/security';
import subscriptionRoutes from './routes/subscription.routes';
import authLinkingRoutes from './routes/authLinking';
import moderationEthosService from './services/moderationEthos.service';
import { mountEthosRoutes } from './routes/ethosMounts';
import {
  BASELINE_CONDUCT_FAMILIES,
  BASELINE_MULTI_FINDING_CAP,
  BASELINE_MULTI_FINDING_SECONDARY_SHARE,
  BASELINE_OXY_CONDUCT_POLICY_VERSION,
  BASELINE_REPETITION_MULTIPLIERS,
  BASELINE_REPETITION_WINDOW_DAYS,
  BASELINE_SEVERITY_RULES,
  BASELINE_STANDING_THRESHOLDS,
} from './utils/moderation.constants';
import emailRoutes from './routes/email';
import emailProxyRoutes from './routes/emailProxy';
import emailInboundRoutes, {
  inboundRateLimit,
  verifyEmailInboundWebhookSecret,
} from './routes/emailInbound';
import emailFeedbackRoutes, { feedbackRateLimit } from './routes/emailFeedback';
import creditsRoutes from './routes/credits';
import oneCreditsRoutes from './routes/oneCredits';
import billingRoutes from './routes/billing';
import mentionBoostCreditRoutes from './routes/mentionBoostCredits';
import accountBillingRoutes from './routes/accountBilling';
import costCenterRoutes from './routes/costCenters';
import inferenceCatalogueRoutes from './routes/inferenceCatalogue';
import inferenceEdgeRoutes, { configuredKaanaClient } from './routes/inferenceEdge';
import { attachRealtimeEdge } from './routes/inferenceRealtime';
import { createKaanaRealtimeClient } from './services/kaanaRealtimeClient';
import { startKaanaCatalogueSyncSchedule } from './services/kaanaCatalogueSync.service';
import { startTopicLearningSchedule } from './services/topics/TopicLearningService';
import { startProviderCostFeedSchedule } from './services/kaanaProviderCostFeed.service';
import { startKaanaSettlementSchedule } from './services/kaanaSettlement.service';
import { startCloudflareWebActivityPoller } from './services/cloudflareWebActivity.service';
import { startPeopleSearchBackfillSchedule } from './services/peopleSearchBackfill.service';
import { startMeteredReceiptReconciliationSchedule } from './services/inferenceMeteredUsage.service';
import inferenceAdminRoutes from './routes/inferenceAdmin';
import inferenceRoutingPolicyRoutes from './routes/inferenceRoutingPolicies';
import inferenceProviderConnectionRoutes from './routes/inferenceProviderConnections';
import inferenceReportingRoutes from './routes/inferenceReporting';
import platformStatsRoutes, { cachedTotalUsers } from './routes/platform-stats';
import {
  initializePlatformActivity,
  observePlatformSocket,
  platformActivityMiddleware,
  stopPlatformActivity,
} from './services/platformActivity.service';
import topicsRoutes from './routes/topics.routes';
import followsV2Routes, { meFollowsRouter } from './routes/follows.v2.routes';
import followRegistryV2Routes from './routes/followRegistry.v2.routes';
import contactsRouter from './routes/contacts';
import postalAddressesRouter from './routes/postalAddresses';
import consoleOnboardingRouter from './routes/consoleOnboarding';
import termsNoticeRouter from './routes/termsNotice';
import userDataRouter from './routes/userData';
import appSignalsRouter from './routes/appSignals';
import applicationAccountsRouter from './routes/applicationAccounts';
import { appAppProfilesRouter, ownerAppProfilesRouter } from './routes/appProfiles';
import identityRoutes from './routes/identity';
import chainsRoutes from './routes/chains';
import identityBackupRoutes from './routes/identityBackup';
import keychainRoutes from './routes/keychain';
import linkedAccountsRoutes from './routes/linkedAccounts';
import { aliasesForUser } from './services/linkedAccounts/linkedAccounts.service';
import identityProofRoutes from './routes/identityProof';
import identityLinkRoutes from './routes/identityLink';
import civicRoutes from './routes/civic';
import nodeRoutes from './routes/nodes';
import { sweepValidations } from './services/civic/validator.service';
import { sweepPersonhoodAudits } from './services/civic/personhoodAudit.service';
import { sweepNodeLiveness } from './services/nodeRegistry.service';
import { expireDueFollows } from './services/followCommand.service';
import { runAutoRechargeSweep } from './services/stripeAccountBilling.service';
import { expireReservations } from './services/inferenceLedger.service';
import { runScheduledReconciliation } from './services/billingReconciliation.service';
import {
  sweepTokenAnomalies,
  TOKEN_ANOMALY_SWEEP_INTERVAL_MS,
} from './services/tokenAnomaly.service';
import { RECONCILIATION_SWEEP_INTERVAL_MS } from './db/schema/billingReconciliation';
import { sweepAllExpiredRows } from '@oxy.so/db/expiry';
import { EXPIRY_SWEEP_INTERVAL_MS, EXPIRY_SWEEP_TARGETS } from './db/expiry';
import { AUTO_RECHARGE_SWEEP_INTERVAL_MS } from './db/schema/billingAutoRechargeAttempts';
import { RESERVATION_EXPIRY_SWEEP_INTERVAL_MS } from './db/schema/usageReservations';
import { UNCONFIRMED_PLATFORM_CREDENTIAL_SWEEP_INTERVAL_MS } from './db/schema/deviceCredentials';
import deviceSessionService from './services/deviceSession.service';
import {
  SPEND_ANOMALY_SWEEP_INTERVAL_MS,
  sweepSpendAnomalies,
} from './services/spendAnomaly.service';
import {
  VALIDATION_SWEEP_INTERVAL_MS,
  PERSONHOOD_AUDIT_SWEEP_INTERVAL_MS,
} from './utils/civic.constants';
import { FOLLOW_EXPIRY_SWEEP_INTERVAL_MS } from './utils/follow.constants';
import { NODE_LIVENESS_SWEEP_INTERVAL_MS } from './utils/nodes.constants';
import didRoutes from './routes/did';
import transparencyRoutes from './routes/transparency';
import updatesManifestRoutes from './routes/updates';
import updatesAdminRoutes from './routes/updatesAdmin';
import { startSmtpInbound, stopSmtpInbound } from './services/smtp.inbound';
import { isOutboundRelayConfigured } from './services/smtp.outbound';
import { smtpOutbound } from './services/smtp.outbound';
import { stopAvatarResolutions } from './services/senderAvatar.service';
import { startFollowOutboxWorker, stopFollowOutboxWorker } from './services/followOutbox.worker';
import {
  startAccountEventWebhookWorker,
  stopAccountEventWebhookWorker,
} from './services/accountEventWebhook.worker';
import {
  startIdentitySignalWorker,
  stopIdentitySignalWorker,
} from './services/identitySignals/worker';
import { startAidReviewWorker, stopAidReviewWorker } from './services/aidReviewWorker';
import {
  startStorageDeletionWorker,
  stopStorageDeletionWorker,
} from './services/accountStorageDeletion.worker';
import { flushCdnInvalidations } from './services/cdnInvalidation';
import { startFileLifecycleWorker, stopFileLifecycleWorker } from './services/fileLifecycle.worker';
import {
  startFileEventDeliveryWorker,
  stopFileEventDeliveryWorker,
} from './services/fileEventDelivery.worker';
import {
  startFileUploadSessionWorker,
  stopFileUploadSessionWorker,
} from './services/fileUploadSession.worker';
import {
  startContentClaimNotificationWorker,
  stopContentClaimNotificationWorker,
} from './services/contentClaims/contentClaimNotification.worker';
import contentClaimRoutes from './routes/contentClaims';
import authorityOrderRoutes from './routes/authorityOrders';
import { seedAuthorityRegistry } from './services/legalModeration/authorityRegistry.service';
import moderationStatementRoutes from './routes/moderationStatements';
import {
  startModerationMailWorker,
  stopModerationMailWorker,
} from './services/legalModeration/moderationMail.service';
import {
  startLegalModerationSweepJobs,
  stopLegalModerationSweepJobs,
} from './queue/legalModerationSweep.queue';
import './services/legalModeration/legalSweepTasks';
import aidRoutes from './routes/aid';
import {
  startNormalizedEventOutboxWorker,
  stopNormalizedEventOutboxWorker,
} from './services/normalizedAppEventOutbox.worker';
import { startBackgroundJobs, stopBackgroundJobs } from './queue/backgroundJobs';
import { getApiRole, isEmailMaintenanceEnabled } from './config/apiRole';
import { startNodeIngestJobs, stopNodeIngestJobs } from './queue/nodeIngest.queue';
import {
  startTransparencyCheckpointJobs,
  stopTransparencyCheckpointJobs,
} from './queue/transparencyCheckpoint.queue';
import { startAssetVariantProducer, stopAssetVariantProducer } from './queue/assetVariants.queue';
import {
  startConductRiskExpiryJobs,
  stopConductRiskExpiryJobs,
} from './queue/conductRiskExpiry.queue';
import { startEthosThresholdJobs, stopEthosThresholdJobs } from './queue/ethosThresholds.queue';
import {
  startSubscriptionExpiryJobs,
  stopSubscriptionExpiryJobs,
} from './queue/subscriptionExpiry.queue';
import {
  startFederatedAvatarRetryJobs,
  stopFederatedAvatarRetryJobs,
} from './queue/federatedAvatarRetry.queue';
import {
  getEnvBoolean,
  validateRequiredEnvVars,
  getSanitizedConfig,
  getEnvNumber,
} from './config/env';
import { logger } from './utils/logger';
import { schedulePeriodicJob, stopPeriodicJobs } from './utils/periodicJobs';
import type { Response } from 'express';
import { authMiddleware, type AuthRequest } from './middleware/auth';
import { requireStaff } from './middleware/requireStaff';
import { createCorsMiddleware, SOCKET_IO_CORS_CONFIG } from './config/cors';
import { refreshOriginRegistry } from './config/dynamicOriginRegistry';
import { reconcileOfficialRedirectUris } from './config/reconcileOfficialRedirectUris';
import { createAdapter } from '@socket.io/redis-adapter';
import { getRedisClient, closeRedis, duplicateRedisSubscriber } from './config/redis';
import { startUserCacheInvalidationSubscriber } from './utils/userCacheInvalidationSubscriber';
import { startAuthorityCacheInvalidationSubscriber } from './utils/authorityCache';
import { startFileCacheInvalidationSubscriber } from './utils/fileCacheInvalidationSubscriber';
import { startServiceEvents } from './utils/serviceEvents';
import { OXY_SERVICE_EVENTS_NAMESPACE } from '@oxy.so/contracts';
import { initializeIO, socketRoomsFor } from './utils/socket';
import { resolveSocketIdentity } from './utils/socketAuth';
import performanceMiddleware, { getMemoryStats, getDatabaseStats } from './middleware/performance';
import { performanceMonitor } from './utils/performanceMonitor';
import { isDatabaseReachable, waitForDatabaseConnection } from './utils/dbConnection';
import { closePostgres, getDb } from './config/postgres';
import { users } from './db/schema/users';
import { isFederatableUser, isPermanentlyGoneActor } from './utils/profileQuery';
import { redirectToLowercaseUsername } from './utils/lowercaseRedirect';
import { errorHandler } from './middleware/errorHandler';
import compression from 'compression';
import swaggerUi from 'swagger-ui-express';
import swaggerSpec from './config/swagger';
import { createInboxMcpHttpService, isInboxMcpResourceHost } from './capabilities/inbox-mcp-http';
import { handleOxyProfileInternalMcp } from './capabilities/oxy-profile.transport';
import foregroundProfilesRouter from './routes/foregroundProfiles';
import { serviceTokenPublicJwks, serviceTokenSigningConfig } from './config/serviceTokenSigning';
import { sendIfDatabaseReadOnly, tolerateReadOnlyAtBoot } from './utils/databaseReadOnly';

// Validate configuration early - fail fast with clear errors
try {
  validateRequiredEnvVars();
  serviceTokenSigningConfig();
  logger.info('Environment configuration validated', getSanitizedConfig());
} catch (error) {
  logger.error('Configuration error:', error);
  process.exit(1);
}

const app = express();

// req.ip is the real client behind the ALB and, once api.oxy.so is proxied,
// Cloudflare: the private socket peer and one Cloudflare edge hop are trusted,
// nothing a caller wrote is (`oxyTrustProxy`, @oxy.so/core/server).
app.set('trust proxy', oxyTrustProxy);
// Express 5 defaults to the `simple` parser (node:querystring), which leaves
// `ids[]=a&ids[]=b` and `filter[kind]=x` as literal keys. Callers outside this
// repository (axios encodes arrays as `key[]`) have always been parsed with
// `qs`, so the API keeps that wire contract.
app.set('query parser', 'extended');

// Which part of the API this process serves (`config/apiRole.ts`). Everything that is
// not the email backend is mounted on `platform`: the app itself in the default role,
// and a detached router that never receives a request in the `inbosh` role.
const apiRole = getApiRole();
const platform: express.Application | express.Router =
  apiRole === 'platform' ? app : express.Router();

// Per-route request metrics (CloudWatch EMF). First, so every response is
// measured, including those the MCP mounts and the limiters below answer.
app.use(routeMetricsMiddleware);

// Security headers middleware (first, before any other middleware)
app.use(securityHeaders);

// The external Inbox MCP endpoint owns its raw JSON body, exact resource host,
// OAuth challenge, and origin policy. Mount it before compression and global
// body parsing so the protocol boundary is enforced exactly once.
const inboxMcpHttpService = createInboxMcpHttpService();
app.all(inboxMcpHttpService.protectedResourceMetadataPath, (request, response) => {
  inboxMcpHttpService.handleProtectedResourceMetadata(request, response);
});
app.all(inboxMcpHttpService.mcpPath, (request, response) => {
  void inboxMcpHttpService.handleMcp(request, response);
});
// The Inbox MCP host's root answers like its MCP endpoint, so a client that probes the
// bare resource URL gets the 401 OAuth challenge. Without it the root serves the public
// API welcome JSON with no authentication, and the client concludes no login is needed.
app.all('/', (request, response, next) => {
  if (!isInboxMcpResourceHost(request.headers.host)) return next();
  void inboxMcpHttpService.handleMcp(request, response);
});

// The internal Capability transport owns its body, never the external OAuth lane.
app.all('/_oxy/mcp', rateLimiter, (request, response) => {
  void handleOxyProfileInternalMcp(request, response);
});

// Compress responses (gzip/brotli)
app.use(compression());

// Some routes need their raw request body before the global JSON/urlencoded
// parsers run. The `/api/` prefix-strip middleware runs AFTER body parsing, so
// at parse time the path may still carry the prefix — guard against BOTH the
// stripped and prefixed forms.
const CACHE_UPLOAD_PATH = '/assets/service/cache';
const CACHE_UPLOAD_PATH_API_PREFIXED = '/api/assets/service/cache';
const FEDERATION_UPLOAD_PATH = '/assets/service/federation';
const FEDERATION_UPLOAD_PATH_API_PREFIXED = '/api/assets/service/federation';
const USER_MEDIA_UPLOAD_PATH = '/assets/service/user-media';
const USER_MEDIA_UPLOAD_PATH_API_PREFIXED = '/api/assets/service/user-media';
const EMAIL_INBOUND_PATH = '/email/inbound';
const EMAIL_INBOUND_PATH_API_PREFIXED = '/api/email/inbound';

/**
 * True only for the service-token media stream-upload requests. Uses `req.path`
 * so a querystring never breaks the match.
 */
function isCacheUploadRequest(req: express.Request): boolean {
  return (
    req.method === 'POST' &&
    (req.path === CACHE_UPLOAD_PATH ||
      req.path === CACHE_UPLOAD_PATH_API_PREFIXED ||
      req.path === FEDERATION_UPLOAD_PATH ||
      req.path === FEDERATION_UPLOAD_PATH_API_PREFIXED ||
      req.path === USER_MEDIA_UPLOAD_PATH ||
      req.path === USER_MEDIA_UPLOAD_PATH_API_PREFIXED)
  );
}

/**
 * A recording target's S3-compatible ingest (ADR 0043 stage 4c): its bodies
 * (media, a JSON manifest, multipart XML) are streamed and signed exactly as
 * sent, so no global parser may consume them, and a part takes longer than the
 * default timeout on a slow link.
 */
function isRecordingIngestRequest(req: express.Request): boolean {
  return (
    req.path.startsWith('/assets/recording-ingest/') ||
    req.path.startsWith('/api/assets/recording-ingest/')
  );
}

function isEmailInboundWebhookRequest(req: express.Request): boolean {
  return (
    req.method === 'POST' &&
    (req.path === EMAIL_INBOUND_PATH || req.path === EMAIL_INBOUND_PATH_API_PREFIXED)
  );
}

// Body parsing middleware - IMPORTANT: Add this before any routes
// Stripe webhook needs raw body for signature verification (must be before express.json)
app.use('/billing/webhook', express.raw({ type: 'application/json' }));
app.use('/billing/peable/events', express.raw({ type: 'application/json', limit: '1mb' }));
// Kaana's settlements are verified against Kaana's signature over their exact
// bytes (Kaana ADR 0002), so the body must reach the route unparsed.
app.use(
  '/internal/kaana/v1/settlements',
  express.raw({ type: 'application/json', limit: MAX_SETTLEMENT_BYTES }),
);
// Identity assertions bind the exact identity lookup bytes, never inference content.
app.use(
  '/internal/kaana/v1/identities',
  express.raw({ type: 'application/json', limit: MAX_IDENTITY_REQUEST_BYTES }),
);
// Email inbound webhook needs raw body for MIME parsing (must be before express.json).
// Authenticate and rate-limit before raw parsing so unauthenticated clients
// cannot force 25 MiB body buffering or consume the Cloudflare Worker quota.
app.use(
  [EMAIL_INBOUND_PATH, EMAIL_INBOUND_PATH_API_PREFIXED],
  verifyEmailInboundWebhookSecret,
  inboundRateLimit,
  express.raw({ type: '*/*', limit: '25mb' }),
);
// Amazon SNS posts its notifications as `text/plain`, so the global JSON parser
// leaves req.body empty and the signature check has nothing to verify. Parse
// this one path as text and let the handler JSON.parse it. Rate-limited first:
// signature verification fetches a certificate, so an unauthenticated flood
// must not be able to drive that.
app.use('/email/feedback/ses', feedbackRateLimit, express.text({ type: '*/*', limit: '256kb' }));

// Skip the global body parsers for routes that require raw bodies so their
// handlers receive the request in the expected format.
const jsonParser = express.json({ limit: '1mb' });
const urlencodedParser = express.urlencoded({ extended: true, limit: '1mb' });
app.use((req, res, next) =>
  isCacheUploadRequest(req) || isEmailInboundWebhookRequest(req) || isRecordingIngestRequest(req)
    ? next()
    : jsonParser(req, res, next),
);
app.use((req, res, next) =>
  isCacheUploadRequest(req) || isEmailInboundWebhookRequest(req) || isRecordingIngestRequest(req)
    ? next()
    : urlencodedParser(req, res, next),
);
// Express 5's parsers leave `req.body` undefined when a request carries no body
// (a bare `POST /session/cancel/:token`), where Express 4's set `{}`. Handlers
// and body schemas here were written against `{}`, and clients send bodiless
// POSTs, so a request no parser claimed still reads as an empty object.
app.use((req, _res, next) => {
  req.body ??= {};
  next();
});

// Request timeout to prevent slow clients holding connections. The cache
// stream-upload legitimately takes longer than a normal request (it pipes up
// to 256 MiB to S3), so it gets a longer socket timeout; everything else keeps
// the tight default.
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const CACHE_UPLOAD_REQUEST_TIMEOUT_MS = 5 * 60_000;
app.use((req, res, next) => {
  const timeoutMs =
    isCacheUploadRequest(req) || isRecordingIngestRequest(req)
      ? CACHE_UPLOAD_REQUEST_TIMEOUT_MS
      : DEFAULT_REQUEST_TIMEOUT_MS;
  req.setTimeout(timeoutMs, () => {
    if (!res.headersSent) {
      res.status(408).json({ error: 'REQUEST_TIMEOUT', message: 'Request timeout' });
    }
  });
  next();
});

// Performance monitoring middleware (before routes)
app.use(performanceMiddleware);

// CORS middleware - reflects request origin with credentials
app.use(createCorsMiddleware());

// Create server for local development and testing
const server = http.createServer(app);

// `GET /v1/realtime` — the inference edge's realtime sessions (OxyHQ/Kaana#90).
// A WebSocket upgrade on its own path, beside Socket.IO's: each listener handles
// only its own path. Configured from the same Kaana binding as the `/v1` router,
// and refusing with a typed `service_unavailable` when there is none.
if (apiRole === 'platform') {
  const realtimeKaanaClient = createKaanaRealtimeClient();
  attachRealtimeEdge(server, {
    ...(configuredKaanaClient === undefined ? {} : { kaanaClient: configuredKaanaClient }),
    ...(realtimeKaanaClient === undefined ? {} : { kaanaRealtimeClient: realtimeKaanaClient }),
  });
}

// Setup Socket.IO with centralized CORS config
const io = new SocketIOServer(server, {
  cors: SOCKET_IO_CORS_CONFIG,
});
initializeIO(io);

// Public, aggregate-only activity stream for oxy.so/dashboard. It carries the
// processing region, a bounded route group and a k-anonymous bucket count —
// never an IP, user, raw path or other request-level value. The Redis adapter
// fans buckets out across API tasks.
if (apiRole === 'platform') {
  const platformActivityNamespace = io.of('/platform-activity');
  initializePlatformActivity(platformActivityNamespace);
  initializePlatformInfrastructure(platformActivityNamespace, () => server.listening);
}

// Attach Redis adapter for multi-instance broadcast (if Redis available)
const redis = getRedisClient();
let userCacheInvalidationSubscriber: { stop: () => Promise<void> } | null = null;
let fileCacheInvalidationSubscriber: { stop: () => Promise<void> } | null = null;
let authorityCacheInvalidationSubscriber: { stop: () => Promise<void> } | null = null;
if (redis) {
  const pubClient = redis.duplicate();
  const subClient = duplicateRedisSubscriber(redis);
  io.adapter(createAdapter(pubClient, subClient));
  logger.info('Socket.IO Redis adapter enabled');
  userCacheInvalidationSubscriber = startUserCacheInvalidationSubscriber(redis);
  // A file's status or visibility changed on another task: drop our copy (ADR 0043).
  fileCacheInvalidationSubscriber = startFileCacheInvalidationSubscriber(redis);
  // Application trust, supervision and organization authority (utils/authorityCache.ts).
  authorityCacheInvalidationSubscriber = startAuthorityCacheInvalidationSubscriber(redis);
}

// `/service-events`: session revocations to every Oxy backend's `OxyServer`,
// relayed from every task over Valkey (utils/serviceEvents.ts). Internal-tier
// service tokens only.
const serviceEvents = startServiceEvents(io.of(OXY_SERVICE_EVENTS_NAMESPACE), redis);

// Store io instance in app for use in controllers
app.set('io', io);

// Custom socket interface to include user property
interface AuthenticatedSocket extends Socket {
  user?: {
    id: string;
    deviceId?: string;
    [key: string]: any;
  };
  /**
   * Anonymous device socket: the server-resolved deviceId for a cookie- or
   * device-token-authed connection with NO user identity (a signed-out tab
   * listening on its `device:<id>` room). Never set from client input.
   */
  deviceId?: string;
}

// Socket.IO rate limiting (applied before auth to protect against unauthenticated floods)
import { createSocketRateLimiter } from './middleware/socketRateLimit';
io.use(createSocketRateLimiter(100, 10_000)); // 100 events per 10s

// Socket.IO authentication middleware — bearer OR device credential.
io.use((socket: AuthenticatedSocket, next) => {
  resolveSocketIdentity(socket.handshake)
    .then((identity) => {
      if (!identity) {
        next(new Error('Authentication error'));
        return;
      }
      if (identity.kind === 'user') {
        socket.user = identity.user;
      } else {
        socket.deviceId = identity.deviceId;
      }
      next();
    })
    .catch((error) => {
      logger.error('Socket authentication error:', error);
      next(new Error('Authentication error'));
    });
});

// Socket connection handling — authenticated users and device-scoped listeners.
io.on('connection', (socket: AuthenticatedSocket) => {
  observePlatformSocket(socket);
  logger.debug('Socket connected', { socketId: socket.id });

  const rooms = socket.user
    ? socketRoomsFor({ user: socket.user })
    : socket.deviceId
      ? socketRoomsFor({ deviceId: socket.deviceId })
      : [];
  for (const room of rooms) {
    socket.join(room);
  }
  if (rooms.length > 0) {
    logger.debug('Socket joined rooms', { socketId: socket.id, rooms });
  }

  socket.on('disconnect', () => {
    logger.debug('Socket disconnected', { socketId: socket.id });
  });

  // For debugging in development only
  if (process.env.NODE_ENV === 'development') {
    socket.onAny((event, ...args) => {
      logger.debug('Socket event received', { socketId: socket.id, event, args });
    });
  }
});

// ============================================
// Auth Session Socket Namespace (Unauthenticated)
// Used for cross-app authentication via QR code
// ============================================
import { initAuthSessionNamespace } from './utils/authSessionSocket';

const authSessionNamespace = io.of('/auth-session');
authSessionNamespace.use(createSocketRateLimiter(20, 10_000)); // Stricter: 20 events per 10s
initAuthSessionNamespace(authSessionNamespace);

// No authentication required for this namespace
authSessionNamespace.on('connection', (socket) => {
  observePlatformSocket(socket);
  logger.debug('Auth session socket connected', { socketId: socket.id });

  // Client joins a room for their session token
  socket.on('join', (sessionToken: string) => {
    if (!sessionToken || typeof sessionToken !== 'string' || sessionToken.length < 10) {
      socket.emit('error', { message: 'Invalid session token' });
      return;
    }

    const room = `auth:${sessionToken}`;
    socket.join(room);
    logger.debug('Client joined auth session room', { socketId: socket.id, room });
    socket.emit('joined', { room: sessionToken });
  });

  socket.on('leave', (sessionToken: string) => {
    const room = `auth:${sessionToken}`;
    socket.leave(room);
    logger.debug('Client left auth session room', { socketId: socket.id, room });
  });

  socket.on('disconnect', () => {
    logger.debug('Auth session socket disconnected', { socketId: socket.id });
  });
});

// Helper for emitting session_update
export function emitSessionUpdate(userId: string, payload: any) {
  const room = `user:${userId}`;
  logger.debug('Emitting session_update', { room, payload });
  io.to(room).emit('session_update', payload);
}

// The database connection lives entirely in the startup gate below
// (`waitForDatabaseConnection` → `connectPostgres`). Nothing here connects at
// import time: `connectPostgres()` is idempotent and the single place a pool is
// opened in this package, and pool sizing belongs there (`PG_MAX_POOL_SIZE`).
// `GET /health` reports reachability with a real round trip rather than a
// driver-side flag.
//
// `ensureFileSha256LiveUniqueIndex()` also used to run here: boot-time index
// reconciliation that dropped the legacy global `sha256_1` index and recreated
// the live-rows-only partial unique on every start — and CRASHED the API on a
// fresh empty database, because `.indexes()` on a collection that does not exist
// yet throws and this `.catch` exits the process. The live-row uniques
// (`files_sha256_owner_user_live_key`, `files_sha256_system_owner_live_key`) are
// declared in the schema and created by a migration, which is what index
// reconciliation is for; there is nothing left for a boot hook to do.

/**
 * How long requests in flight at SIGTERM may finish before their connections
 * are closed. ECS has already deregistered the task — the load balancer sends
 * it nothing new — so what is left is in flight; it stays under the 30 s force
 * timer below and ECS's default stopTimeout.
 */
const HTTP_DRAIN_MS = 20_000;

/** Stop accepting, let requests in flight finish, then close what is left. */
function drainHttpServer(): Promise<void> {
  return new Promise((resolve) => {
    const deadline = setTimeout(() => server.closeAllConnections(), HTTP_DRAIN_MS);
    deadline.unref();
    server.close(() => {
      clearTimeout(deadline);
      logger.info('HTTP server closed');
      resolve();
    });
    server.closeIdleConnections();
  });
}

// Graceful shutdown. Order matters: nothing closes Postgres or Redis while a
// request or a periodic job may still use them — that is what made the task
// oxy-api:826 replaced log "PostgreSQL is not connected" from eight sweeps.
async function gracefulShutdown(signal: string) {
  logger.info(`${signal} received, starting graceful shutdown`);

  const forceTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, 30_000);
  forceTimer.unref();

  await drainHttpServer();
  await stopPeriodicJobs();
  // Mail reads queue sender-avatar lookups; the running few finish before Postgres closes.
  await stopAvatarResolutions();

  stopPlatformActivity();
  await stopPlatformInfrastructure();
  stopFollowOutboxWorker();
  stopNormalizedEventOutboxWorker();
  await stopPeablePersonalRuntime();
  stopAccountEventWebhookWorker();
  stopIdentitySignalWorker();
  stopAidReviewWorker();
  stopStorageDeletionWorker();
  stopFileLifecycleWorker();
  stopFileEventDeliveryWorker();
  stopFileUploadSessionWorker();
  stopContentClaimNotificationWorker();
  stopModerationMailWorker();
  await flushCdnInvalidations();
  await stopBackgroundJobs();
  await stopNodeIngestJobs();
  await stopTransparencyCheckpointJobs();
  await stopAssetVariantProducer();
  await stopConductRiskExpiryJobs();
  await stopEthosThresholdJobs();
  await stopLegalModerationSweepJobs();
  await stopSubscriptionExpiryJobs();
  await stopFederatedAvatarRetryJobs();
  await stopSmtpInbound();
  smtpOutbound.shutdown();
  if (userCacheInvalidationSubscriber) {
    await userCacheInvalidationSubscriber.stop();
    userCacheInvalidationSubscriber = null;
  }
  if (fileCacheInvalidationSubscriber) {
    await fileCacheInvalidationSubscriber.stop();
    fileCacheInvalidationSubscriber = null;
  }
  if (authorityCacheInvalidationSubscriber) {
    await authorityCacheInvalidationSubscriber.stop();
    authorityCacheInvalidationSubscriber = null;
  }
  await serviceEvents.stop();
  await closeRedis();
  await closePostgres();
  await shutdownTelemetry();
  stopRouteMetrics();

  logger.info('All connections closed, exiting');
  process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

// API Routes
app.get('/', async (_req, res) => {
  try {
    // At most a couple of seconds old (platform stats' freshness): an exact
    // count of every user on every anonymous hit was a full-table scan.
    const usersCount = await cachedTotalUsers();
    res.json({
      message: 'Welcome to the API',
      users: usersCount,
    });
  } catch (error) {
    if (sendIfDatabaseReadOnly(res, error)) return;
    logger.error('Error in root endpoint:', error);
    res.status(500).json({
      message: 'Error fetching stats',
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

// Health check endpoint
//
// This is the ALB target-group check: a 503 here drains the task out of the
// load balancer, so it answers 503 only for what replacing the task can fix:
// the DATABASE being unusable, or this task's Redis client having ended for
// good (an outage of Valkey itself is "degraded", see below).
//
// The probe is a real `select 1` round trip, NOT the existence of a connection
// object: a driver-side "connected" flag can report a healthy database while
// it is refusing work. `isDatabaseReachable()` cannot: it either gets a
// row back over the same pool real requests use, or it does not.
//
// A mutation test on `isDatabaseReachable` that stops the database BEFORE
// startup SURVIVES — no pool is ever published, so both the honest and the
// broken implementation answer "down". The honest test drops the database out
// from under a LIVE pool; that is the only way the difference between "the
// pool object exists" and "the server answers" becomes observable. See
// `src/__tests__/healthGate.test.ts`.
app.get('/health', async (_req, res) => {
  try {
    const isDatabaseUp = await isDatabaseReachable();
    const redisClient = getRedisClient();
    const redisStatus = redisClient
      ? redisClient.status === 'ready'
        ? 'connected'
        : 'disconnected'
      : 'not configured';

    // A Valkey that is down or reconnecting is "degraded", not "down": every
    // task sees the same outage, every limiter admits requests uncounted
    // meanwhile (`rateLimiter.ts`), and the client reconnects on its own
    // (`redisRetryStrategy`), so replacing tasks would only add a rolling
    // restart to it. A client that has ENDED is different: it never reconnects,
    // so this task stays without its cache, subscribers and queues until it is
    // replaced. Answering 503 for that is what lets the orchestrator do it.
    const isRedisDown = redisClient && redisClient.status !== 'ready';
    const isRedisEnded = redisClient?.status === 'end';
    const isHealthy = isDatabaseUp && !isRedisEnded;

    res.status(isHealthy ? 200 : 503).json({
      status: isHealthy ? (isRedisDown ? 'degraded' : 'operational') : 'down',
      timestamp: new Date().toISOString(),
      database: isDatabaseUp ? 'connected' : 'disconnected',
      redis: isRedisEnded ? 'ended' : redisStatus,
    });
  } catch (error) {
    logger.error('Health check error:', error);
    res.status(503).json({
      status: 'down',
      timestamp: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

// Performance monitoring endpoint — Oxy platform STAFF only.
//
// `authMiddleware` was the entire gate here, under a comment that read
// "protected, for admin/internal use". Those two claims are not the same one:
// `authMiddleware` proves the caller holds a valid session and says nothing
// about who they are, so "admin/internal" described an audience the code never
// restricted to. Any authenticated Oxy user could read this payload, and the
// gap had to be read to be seen — the comment asserted the protection it was
// standing in for.
//
// What that exposed, field by field:
//   - `memory`     — this process's RSS and heap figures.
//   - `database`   — the DATABASE HOSTNAME and database name from
//                    `DATABASE_URL` (`getDatabaseStats`), i.e. the RDS endpoint.
//   - `performance.slowOperations` — keyed by method + Express route template.
//                    Concrete ids, usernames, query strings and user agents are
//                    deliberately never retained by the monitor.
//
// `requireStaff` is this repo's existing gate for that audience — the same one
// `/platform-stats`, `/inference/admin`, `/cost-centers` and the staff-only
// `/store` writes stand behind — and it MUST run after `authMiddleware`, which
// is what populates the `req.user` it reads. Composed in that order, an
// anonymous caller gets 401 from `authMiddleware` and an authenticated
// non-staff caller gets 403 from `requireStaff`.
//
// Gate coverage: `src/__tests__/metricsStaffGate.test.ts`.
app.get('/metrics', authMiddleware, requireStaff, (_req: AuthRequest, res: Response) => {
  try {
    const memoryStats = getMemoryStats();
    const connectionStats = getDatabaseStats();
    const perfSummary = performanceMonitor.getSummary();
    const slowOperations = performanceMonitor.getSlowOperations(1000);

    res.json({
      timestamp: new Date().toISOString(),
      memory: memoryStats,
      database: connectionStats,
      performance: {
        summary: perfSummary,
        slowOperations: slowOperations.map((op) => ({
          operation: op.operation,
          avgDuration: op.avgDuration,
          count: op.count,
          maxDuration: op.maxDuration,
        })),
      },
    });
  } catch (error) {
    if (sendIfDatabaseReadOnly(res, error)) return;
    logger.error('Metrics endpoint error:', error);
    res.status(500).json({
      error: 'Failed to retrieve metrics',
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

// Strip /api/ prefix — SDK clients and Next.js BFF may prepend /api before paths
app.use((req, _res, next) => {
  if (req.url.startsWith('/api/') || req.url === '/api') {
    req.url = req.url.slice(4) || '/';
  }
  next();
});

// Count completed platform requests into short anonymous buckets. Mount after
// the /api normaliser so the exclusion set sees canonical paths.
platform.use(platformActivityMiddleware);

// Public signing metadata is cacheable and must remain reachable by every Oxy
// service verifier. It carries public keys only and sits outside the shared-IP
// application limiter so a busy NAT cannot turn valid service tokens into an
// authentication outage.
platform.get('/.well-known/jwks.json', (_request, response) => {
  response.set('cache-control', 'public, max-age=300, must-revalidate');
  response.json({ keys: serviceTokenPublicJwks() });
});

// Apply rate limiting middleware globally (before application routes)
// Note: Auth routes have their own stricter rate limiting
app.use(rateLimiter);
// The per-CREDENTIAL budget every service token answers to. Mounted HERE, beside
// the general limiter it replaces for that traffic: both skip requests the other
// charges, so each request is counted exactly once (see
// `isFirstPartyServiceRequest`). Removing this mount would leave service traffic
// with no global ceiling at all.
app.use(serviceCredentialLimiter);
app.use(bruteForceProtection);

// No route below is CSRF-protected, because none has to be. The API sets no
// cookie and accepts no ambient credential: every write authenticates with an
// explicit `Authorization` header, or with a secret or signature inside the
// request, and a browser attaches none of these to a cross-site request on its
// own (issue #1044). Adding a cookie credential would bring the threat back, and
// the defence with it.

// API Routes
// The root authorization-server metadata is for api.oxy.so only. Served on the Inbox
// MCP host it advertises a different issuer, which RFC 8414 clients reject before OAuth.
app.use((request, response, next) => {
  if (
    request.method === 'GET' &&
    request.path === '/.well-known/oauth-authorization-server' &&
    isInboxMcpResourceHost(request.headers.host)
  ) {
    response.status(404).json({ error: 'not_found' });
    return;
  }
  next();
});
// Apply stricter rate limiting to auth routes
platform.use(mcpOAuthDiscoveryRouter);
platform.use('/auth/mcp/oauth', authRateLimiter, mcpOAuthRoutes);
platform.use('/auth', authRateLimiter, authRoutes);
platform.use('/auth/agent', authRateLimiter, agentAuthRoutes);
platform.use('/_oxy/capabilities', foregroundProfilesRouter);
platform.use('/auth/resources', authRateLimiter, resourceIntrospectionRoutes);
platform.use('/v1/products', productAccessRoutes);
platform.use('/v1/products', productCatalogueRoutes);
platform.use('/auth', userRateLimiter, authLinkingRoutes); // Auth linking (requires auth)
platform.use('/assets', assetRoutes);
// Public by-id resolver behind cloud.oxy.so/<id> (ADR 0047). No auth — serves
// ONLY public CDN-backed assets via 302; 404 otherwise. Skipped by rl:general
// and slowDown (`isCdnResolverPath`), so its own per-visitor limiter MUST stay
// on this mount.
platform.use('/cdn', cdnResolverLimiter, cdnRoutes);
// Oxy Updates (self-hosted expo-updates). The PUBLIC manifest endpoint has NO
// auth — devices fetch it with only expo-updates headers — so it is mounted
// here with its own limiter. The admin router (bearer/service-token
// authenticated writes) shares the /updates/v1
// base; Express falls through to it for any path the manifest router does not
// own. `/updates/v1` is namespaced strictly under `/updates` so it never clashes
// with the bare `/v1` alia-compat mount below.
platform.use('/updates/v1', updatesManifestRoutes);
platform.use('/updates/v1', updatesAdminRoutes);
platform.use('/storage', userRateLimiter, storageRoutes);
platform.use('/search', searchRoutes);
platform.use('/profiles', profilesRouter);
// Mount the user app-data KV store BEFORE the generic /users mount so the
// `/users/me/app-data/:namespace[/:key]` paths are owned by their dedicated
// router. Mounting after /users would still work in practice (no route inside
// `usersRouter` matches `/me/app-data/...`) but the explicit ordering makes
// the routing topology unambiguous.
// The retired Terms & Privacy Policy change notice, kept for shipped apps.
// Mounted first so the generic `/users` routers below never see it;
// `authMiddleware` before the limiter, which keys on `req.user`. A notice about
// one's own account is a self operation, so a supervised account calls it too.
platform.use(
  '/users/me/terms-notice',
  (_req, res, next) => {
    res.locals.supervisedSelfOperation = true;
    next();
  },
  authMiddleware,
  userRateLimiter,
  termsNoticeRouter,
);
// The profile the account shows in each application (`routes/appProfiles.ts`, OxyHQ/oxy#2602).
// Mounted before the generic `/users` router so `/users/me/app-profiles` is never read as a
// `/users/:userId` path. Authenticates and rate-limits inside the router (per account).
platform.use('/users/me/app-profiles', ownerAppProfilesRouter);
// Password and authenticator of the signed-in account (`routes/accountSecurity.ts`).
// Its own per-account limiters; not behind `userRateLimiter`, which `/users`
// below applies, so no request is counted twice.
platform.use('/users/me', accountSecurityRoutes);
platform.use('/users/me/app-data', userRateLimiter, userDataRouter);
platform.use('/users', userRateLimiter, usersRouter); // Per-user rate limiting for authenticated routes
platform.use('/session/device', userRateLimiter, sessionDeviceRouter);
platform.use('/session', userRateLimiter, sessionRouter);
// The person's own session or an Oxy service acting for them (ADR 0066), then the per-account limit: both inside
// the router (`routes/privacy.ts`), in that order. The limit must run AFTER authentication, since it keys on
// `req.user`: mounted before it, it silently no-op'd and every privacy read fell to the shared per-IP budget. And a
// session-only `authMiddleware` here refused the service credential Mention reads a reader's blocks and
// restrictions with, so those reads were made with the reader's own bearer and spent the reader's budget, which
// they shared with everything the app asks Oxy: a reader who scrolled got 429s, and Mention, which fails closed on
// these lists, answered 503 to their replies.
platform.use('/privacy', privacyRoutes);
platform.use('/analytics', userRateLimiter, authMiddleware, analyticsRoutes);
platform.use('/payments', userRateLimiter, paymentRoutes);
platform.use('/notifications', userRateLimiter, notificationsRouter);
// `/ethos/*` and its deprecated `/reputation/*` alias (`routes/ethosMounts.ts`).
mountEthosRoutes(platform);
platform.use('/wallet', userRateLimiter, walletRoutes);
// The app store. Mounted bare because the router serves both a public
// storefront and authenticated writes, so auth is declared per route
// inside it — a blanket middleware here would lock the storefront or leave the
// reviews open.
platform.use('/store', storeRoutes);
// Stickers: the same shape — a public catalogue and per-route guards for the
// signed-in picker and the staff tools.
platform.use('/stickers', stickerRoutes);
platform.use('/location-search', locationSearchRoutes);
platform.use('/applications', applicationRoutes);
// An application has Oxy send one fixed-template invitation email for it
// (`invitations:email`). Service tokens only, so no `userRateLimiter`: the
// router keys its own limiter on the calling credential.
platform.use('/apps/invitations', appInvitationRoutes);
// Gemies' staff replies to customers, sent from the support address. Service tokens
// of the Gemies backend only; the router keys its own limiter on the credential.
platform.use('/support', supportEmailRoutes);
// An Oxy app proves which app it is (ADR 0045): the person's bearer, a platform
// proof, an Oxy-signed `OXY-APP+JWT` back.
platform.use('/apps', userRateLimiter, appAssertionRoutes);
// Service-to-service only. The router gates ITSELF on a valid service token AND
// a platform-trusted calling application (`routes/internal.ts`), so the mount
// adds no middleware of its own — putting the gate in the router means an
// endpoint added there cannot be mounted past it.
//
// No `userRateLimiter` — that limiter keys on a
// user session this router has none of; its limiter keys on the calling
// application instead.
// Kaana's control plane (Kaana ADR 0002): grants and settlements for
// kaana.ai/v1. Its own gate (Kaana's workload, audience oxy-api:kaana-control),
// mounted BEFORE `/internal`, whose gate accepts only `oxy-api` tokens.
platform.use('/internal/kaana/v1', internalKaanaIdentityRoutes);
platform.use('/internal/kaana/v1', internalKaanaRoutes);
platform.use('/internal', internalRoutes);
// Account events (OxyHQ/Mention#1169): the pull feed each relying application
// reconciles erasures from. Service tokens only, scoped to the caller's own
// events, limited per calling application inside the router.
platform.use('/account-events', accountEventRoutes);
// Unified Account graph (tree + membership + service credentials). Per-route
// rate limiters (rl:accounts:*) live inside the router.
platform.use('/accounts', agentKeysRoutes);
platform.use('/accounts', organizationIdentityKeyRoutes);
platform.use('/accounts', accountRoutes);
// Oxy Family membership (organizer + member personal accounts). Per-route
// rate limiters (rl:families:*) live inside the router, same as `/accounts`.
platform.use('/families', familyRoutes);
platform.use('/organizations', organizationRoutes);
platform.use('/safety', supervisionRoutes);
platform.use('/safety', safetyRoutes);
// Content claims (ADR 0043 D10): the public "Report content / rights claim"
// intake (`POST /`, no session needed, limited per IP and per claimant email
// inside the router) and the staff review behind `content:claims`.
platform.use('/content-claims', contentClaimRoutes);
// DSA art. 17 statements of reasons and the directives Oxy sends applications.
platform.use('/moderation', moderationStatementRoutes);
// Orders from public authorities (DSA art. 9 and 10): registered authorities only.
platform.use('/authority-orders', authorityOrderRoutes);
// Aid decisions (ADR 0071): a person's own reads and the staff writes. The
// router authenticates and limits every route itself.
platform.use('/aid', aidRoutes);
platform.use('/capabilities', userRateLimiter, capabilityRoutes);
platform.use('/devices', userRateLimiter, devicesRouter);
platform.use('/security', userRateLimiter, securityRoutes);
// Linked external accounts (Mastodon-API, Bluesky) proven by OAuth. The router
// owns its auth per route: user session for start/list/revoke, a service token
// with `linked-accounts:read` for `/by-user/:userId`, and NONE for the OAuth
// callback, which the spent challenge row authenticates (a top-level redirect
// from the other network carries no Oxy bearer). Its own limiters live inside.
platform.use('/linked-accounts', userRateLimiter, linkedAccountsRoutes);
platform.use('/subscription', userRateLimiter, subscriptionRoutes);
app.use('/email/proxy', emailProxyRoutes); // public, no auth — must be before /email
app.use('/email/inbound', emailInboundRoutes); // Cloudflare Email Routing webhook — must be before /email
// Bounce/complaint ingestion from SES (SNS) and Brevo. Unauthenticated by
// necessity — neither provider carries an Oxy session — so each half
// authenticates itself: an SNS signature, or a shared secret. Must be before
// /email, which requires a session.
app.use('/email/feedback', feedbackRateLimit, emailFeedbackRoutes);
app.use('/email', userRateLimiter, emailRoutes);
// The public inference edge (issue #972 workstream 4, ADR 0010). Mounted at
// `/v1` BEFORE `/v1/models`, so it owns `/v1/responses`,
// `/v1/chat/completions` and `/v1/generations/:id`. It carries no
// `userRateLimiter`: its callers are application credentials, not users, and it
// applies its own per-credential and per-application budgets (`rl:machine:*`,
// `rl:inference:edge:`) keyed on the credential rather than on an IP.
platform.use('/v1', inferenceEdgeRoutes);
// The SAME catalogue router that serves `/models`, so `GET /v1/models` and
// `GET /models` can never diverge — one selectability predicate, one audience
// rule, one code path.
platform.use('/v1/models', inferenceCatalogueRoutes);
platform.use('/credits', oneCreditsRoutes);
platform.use('/credits', userRateLimiter, creditsRoutes);
// Account-scoped billing (issue #972, sections 7.1/7.4/7.5). Mounted BEFORE
// `/billing`, or Express hands `accounts` and `cost-centers` to the
// personal-billing router as ordinary paths and every route below 404s. The
// pre-existing `/billing` routes stay exactly as they are: they key on the
// bearer's own subject, which is correct for a person managing their own
// API-credit product, and these are the account-scoped INFERENCE money surface.
platform.use('/billing/accounts', accountBillingRoutes);
platform.use('/billing/cost-centers', costCenterRoutes);
platform.use('/billing/peable/events', peableEventRoutes);
platform.use('/billing/mention-boost-credits', mentionBoostCreditRoutes);
platform.use('/billing', billingRoutes);
// The canonical model catalogue (issue #972, ADR 0008). The mount path is
// unchanged because Console still calls `GET /models/stats`; what it serves is
// now real catalogue data instead of four hardcoded product tiers.
platform.use('/models', inferenceCatalogueRoutes);
// The staff-only commercial-permission workflow. A separate mount rather than a
// path under `/models`, because approving a route is not a catalogue read and
// must never be reachable by widening a read route's matcher.
platform.use('/inference/admin', inferenceAdminRoutes);
// The customer's own routing configuration (issue #972, workstream 6). NOT under
// `/models`: a routing POLICY is a per-account constraint set, while the
// catalogue's routing PROFILES are shared objects Oxy publishes — ADR 0008 keeps
// the two apart, and one mount serving both would be the first place they blur.
platform.use('/inference/routing-policies', inferenceRoutingPolicyRoutes);
// BYOK provider connections (issue #972, workstream 10). Its own mount for the
// same reason the routing policies have one: a customer's own upstream
// credential is not a catalogue object, and Oxy holds only a REFERENCE to it —
// never the credential, in any table, response or log.
platform.use('/inference/provider-connections', inferenceProviderConnectionRoutes);
// The customer's own usage, spend, balance and budgets (issue #972, workstream
// 8). Its own mount, and NOT under `/billing`: that surface is the Stripe and
// credits lane, while this one reads the exact inference ledger and the usage
// rollups. One mount serving both would be the first place "what Stripe
// charged" and "what the ledger recorded" blur, which is the distinction the
// whole workstream exists to keep.
platform.use('/inference/reporting', inferenceReportingRoutes);
platform.use('/platform-stats', platformStatsRoutes);
platform.get('/platform-infrastructure', async (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(await refreshInfrastructure());
  } catch {
    res.status(503).json({ error: 'Infrastructure snapshot unavailable' });
  }
});
platform.use('/topics', topicsRoutes);
// The follow graph. `/v2` because these are new operations rather than a new
// spelling of the legacy toggle — the two coexist while applications migrate.
platform.use('/v2/follows', userRateLimiter, followsV2Routes);
platform.use('/v2/me', userRateLimiter, meFollowsRouter);
// The registry an application talks to: namespaces, kinds, targets. Separate
// from `/v2/follows` because it is authorized on the application's ownership of
// a namespace rather than on the user's own graph.
platform.use('/v2/follow-targets', userRateLimiter, followRegistryV2Routes);
platform.use('/contacts', userRateLimiter, contactsRouter);
platform.use('/addresses', userRateLimiter, postalAddressesRouter);
platform.use('/console/onboarding', userRateLimiter, consoleOnboardingRouter);
// Service-token-only cross-app signal ingest (endorsements + interests).
platform.use('/app-signals', appSignalsRouter);
platform.use('/application-accounts', applicationAccountsRouter);
// One application's own profile of a person (`routes/appProfiles.ts`): the application is
// the verified credential's, never a request value.
platform.use('/app-profiles', appAppProfilesRouter);
// Encrypted off-device identity backup (b3 Feature 1). Mixed private (bearer
// upsert/status/delete) + public (restore-by-locator) routes; each gates its own
// auth. Mounted
// BEFORE `/identity` so the more specific `/identity/backup` prefix wins.
platform.use('/identity/backup', identityBackupRoutes);
// The Oxy Keychain (ADR 0063): an end-to-end encrypted vault per personal
// account; Oxy keeps ciphertext, public keys and signatures only. Bearer only,
// the account's own device sessions or the platform's `host.self` token; each
// route checks the signed roster's rules on every write.
platform.use('/keychain', keychainRoutes);
// Linking Commons to an account without a key from two devices (ADR 0030): a
// relay for the root proof Commons signs, confirmed by an email code. Before
// `/identity`.
platform.use('/identity/link', identityLinkRoutes);
// One-use challenges for root proofs (ADR 0024 D7), root readiness metadata and
// a personal account's key history. Bearer only; a challenge authorizes nothing
// until a root signs it, and neither read carries ciphertext. Three exact paths,
// before `/identity`.
platform.use('/identity', identityProofRoutes);
// Self-sovereign identity layer: signed records + verified-domain badges.
// Mixed public/private routes (each gates its own auth); writes are
// Bearer-authenticated.
platform.use('/identity', identityRoutes);
// Civic / Commons layer: public signed DNI card (more routes in Fase 2/3).
// Public read (each route gates its own auth).
// App-authored chain writes: a SERVICE credential appending to a person's chain
// on behalf of an Oxy app. Service-token authenticated. Deliberately NOT under
// /identity — that router binds a record's subject to the authenticated user,
// which is the opposite of what this does.
platform.use('/chains', chainsRoutes);
platform.use('/civic', civicRoutes);
// User nodes (F5a decentralization): the caller's node status + revoke. Bearer-
// authenticated (each route gates its own auth). Node registration itself
// flows through POST /identity/records.
platform.use('/nodes', nodeRoutes);

// ActivityPub endpoints — serves actor profiles and public keys for federation.
import {
  getInstanceActor,
  getUserActor,
  isOwnFederationDomain,
} from './services/federation.service';
import federationRoutes from './routes/federation';
import { createWebfingerHandler } from './routes/webfinger';
import {
  createUrlBuilders,
  INSTANCE_ACTOR_USERNAME,
  normalizeActorUsername,
} from '@oxy.so/federation';
import { goneTombstone } from '@oxy.so/federation/node';
import { accountNameParts } from './utils/displayName';
import { accountNameColumns } from './utils/publicUserProjection';
import { ensureStorageProductRegistered } from './services/storageQuota.service';

// Federation domain constant — used by nodeinfo, webfinger, and actor endpoints
const AP_DOMAIN = process.env.FEDERATION_DOMAIN || 'oxy.so';

/**
 * The one account whose username matches, case-insensitively, or `undefined`.
 *
 * Written against the EXPRESSION `users_lower_username_key` is built on
 * (`lower(btrim(username))`), which is what makes it an index seek rather than
 * a full scan on every actor/WebFinger lookup.
 *
 * The projection is exactly the union of what `isFederatableUser` gates on and
 * what `getUserActor` renders — `select: false` does not survive into drizzle,
 * so a bare `select()` here would pull `phone`, `refresh_token` and the contact
 * hashes into a public, unauthenticated handler.
 */
async function findFederatableUserByUsername(username: string) {
  const [row] = await getDb()
    .select({
      id: users.id,
      username: users.username,
      ...accountNameColumns,
      avatar: users.avatar,
      bio: users.bio,
      description: users.description,
      kind: users.kind,
      type: users.type,
      accountStatus: users.accountStatus,
      ethosTier: users.ethosTier,
      fediverseSharing: users.privacyFediverseSharing,
    })
    .from(users)
    .where(sql`lower(btrim(${users.username})) = lower(btrim(${username}))`)
    .limit(1);

  if (!row) {
    return undefined;
  }

  // `isFederatableUser` is the SHARED discovery predicate (`utils/profileQuery.ts`),
  // and it reads the nested `privacySettings.fediverseSharing`. Reshaping
  // here keeps ONE authority for "may this account be discovered over
  // ActivityPub" rather than a second copy of the rule written in SQL.
  return {
    ...row,
    privacySettings: { fediverseSharing: row.fediverseSharing },
  };
}

// Instance actor
platform.get('/ap/actor', async (_req: any, res: Response) => {
  try {
    const actor = await getInstanceActor();
    res.setHeader('Content-Type', 'application/activity+json');
    res.json(actor);
  } catch (err) {
    if (sendIfDatabaseReadOnly(res, err)) return;
    logger.error('[ap/actor] failed to build instance actor:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Per-user actor profiles
platform.get('/ap/users/:username', async (req: any, res: Response) => {
  try {
    const { username } = req.params;

    // Actor URLs are lowercase (ADR 0074): a capital is the same actor under a
    // non-canonical address, so it is sent to the lowercase one.
    if (
      redirectToLowercaseUsername(
        req,
        res,
        username,
        (lowercase) => `/ap/users/${encodeURIComponent(lowercase)}`,
      )
    ) {
      return;
    }

    // Instance actor
    if (normalizeActorUsername(username) === INSTANCE_ACTOR_USERNAME) {
      const actor = await getInstanceActor();
      res.setHeader('Content-Type', 'application/activity+json');
      res.setHeader('Cache-Control', 'max-age=1800');
      return res.json(actor);
    }

    // Per-user actor
    const user = await findFederatableUserByUsername(username);
    if (!user || !isFederatableUser(user)) {
      // An archived channel or community is gone for good: a Tombstone, which is
      // what makes Lemmy, PieFed, Mbin and Mastodon drop their copy.
      if (isPermanentlyGoneActor(user)) {
        res.setHeader('Content-Type', 'application/activity+json');
        res.setHeader('Cache-Control', 'max-age=1800');
        return res
          .status(410)
          .json(
            goneTombstone(createUrlBuilders(AP_DOMAIN).actor(normalizeActorUsername(username))),
          );
      }
      return res.status(404).json({ error: 'User not found' });
    }

    const actor = await getUserActor({
      username: user.username,
      name: accountNameParts(user),
      avatar: user.avatar,
      bio: user.bio,
      description: user.description,
      kind: user.kind,
      alsoKnownAs: await aliasesForUser(user.id),
    });
    if (!actor) return res.status(500).json({ error: 'Failed to build actor' });

    res.setHeader('Content-Type', 'application/activity+json');
    res.setHeader('Cache-Control', 'max-age=1800');
    return res.json(actor);
  } catch (err: any) {
    if (sendIfDatabaseReadOnly(res, err)) return;
    logger.error('Actor endpoint error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// NodeInfo — required by some servers (e.g. Threads) to validate federation
platform.get('/.well-known/nodeinfo', (_req: any, res: Response) => {
  res.json({
    links: [
      {
        rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0',
        href: `https://${AP_DOMAIN}/nodeinfo/2.0`,
      },
    ],
  });
});

platform.get('/nodeinfo/2.0', async (_req: any, res: Response) => {
  try {
    const [{ value: total }] = await getDb()
      .select({ value: count() })
      .from(users)
      .where(ne(users.accountStatus, 'archived'));
    res.json({
      version: '2.0',
      software: { name: 'oxy', version: '2.0.0' },
      protocols: ['activitypub'],
      usage: { users: { total, activeMonth: total, activeHalfyear: total }, localPosts: 0 },
      openRegistrations: false,
    });
  } catch (err) {
    if (sendIfDatabaseReadOnly(res, err)) return;
    logger.error('NodeInfo 2.0 failed', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// WebFinger endpoint
platform.get(
  '/.well-known/webfinger',
  createWebfingerHandler({
    domain: AP_DOMAIN,
    isOwnFederationDomain,
    findUserByUsername: findFederatableUserByUsername,
    isFederatableUser,
    isGoneUser: isPermanentlyGoneActor,
    logger,
  }),
);

// Federation identity & sign-on-behalf endpoints.
//
// The private key NEVER leaves Oxy. Relying apps (e.g. Mention) publish their
// actor's `publicKey` block via `GET /federation/public-key/:username` and
// obtain HTTP-Signature signatures via `POST /federation/sign`, both gated by a
// service token with the `federation:write` scope and bound to the credential's
// own registered domain. The legacy `GET /federation/keypair/:username` route —
// which returned `privateKeyPem` — has been removed in favour of these.
// The federation sign-on-behalf surface is service-to-service (federation:write
// service token) and legitimately high-frequency: a relying app fans its whole
// outbound-signing workload (outbox backfill, delivery fan-out) through one NAT
// egress IP. It is therefore EXCLUDED from the per-IP browser budget (rl:general)
// — which a backfill would exhaust in seconds → 429 → silent federation outage —
// and capped instead by this dedicated high-ceiling limiter. Mounted before the
// router so it also bounds unauthenticated floods.
platform.use('/federation', federationServiceLimiter, federationRoutes);

// Self-sovereign DID documents (did:web). Public, cacheable, CORS-open, no
// auth — served at the API root beside the WebFinger/ActivityPub handlers
// (the apex proxy must forward `/u/*/did.json` + `/.well-known/did.json`).
platform.use('/', didRoutes);

// Transparency log — signed checkpoints over every subject's chain head, plus
// the inclusion proofs that let anyone audit their own history WITHOUT trusting
// this server. Public, cacheable, CORS-open, no auth (an audit trail nobody
// can read is not an audit trail); own rate-limit prefix inside the router.
platform.use('/transparency', transparencyRoutes);

// Swagger API documentation (non-production only)
if (process.env.NODE_ENV !== 'production') {
  platform.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      customSiteTitle: 'Oxy API Documentation',
    }),
  );
  // Serve raw OpenAPI spec as JSON
  platform.get('/docs.json', (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.send(swaggerSpec);
  });
}

// 404 handler for undefined routes
app.use((_req: express.Request, res: express.Response) => {
  res.status(404).json({ error: 'NOT_FOUND', message: 'Resource not found' });
});

// Global error handler — standardised { error, message, details? } format
// Must be registered last so it catches errors from all routes and middleware above
app.use(errorHandler);

// The 4100 default is a LOCAL DEV default only — ECS injects PORT explicitly
// (oxy-infra terraform-uswest2/app-services.tf sets it to 8080). 4100 is
// oxy-api's slot in the per-app port map so several Oxy backends can run
// side by side on one machine.
const PORT = getEnvNumber('PORT', 4100);

/** How long startup keeps retrying the database before the process gives up. */
const DATABASE_STARTUP_TIMEOUT_MS = 30_000;

/**
 * The startup gate, and everything chained behind it.
 *
 * **`server.listen` MUST stay inside this function, after the `await`.** A task
 * that listens before the database answers joins the ALB target group and
 * starts serving 500s; the gate is what makes "in the target group" mean "can
 * actually serve". `waitForDatabaseConnection` RETRIES inside the deadline
 * because `postgres.js` makes a single connection attempt and does not retry
 * internally — on ECS a task can start before RDS finishes a
 * failover, and a single attempt would turn seconds of unavailability into a
 * crash loop.
 *
 * Exported, and taking the deadline as a parameter, for exactly one reason:
 * this body used to live inside `if (require.main === module)`, where it could
 * never run under a test runner — so the gate, the single most consequential
 * ordering in the file, was unreachable by any in-process test and every version
 * of that test was really a test of something else. `__tests__/bootGate.test.ts`
 * calls it directly, with a short deadline for the unreachable-database case.
 * The entry point below is unchanged in behaviour.
 */
export async function bootstrap(
  startupTimeoutMs: number = DATABASE_STARTUP_TIMEOUT_MS,
): Promise<void> {
  // Open the Postgres pool and wait for it to actually answer before starting
  // the server. This prevents queries from executing before the database is
  // ready.
  await waitForDatabaseConnection(startupTimeoutMs);
  if (apiRole === 'inbosh') {
    await bootstrapInbosh();
    return;
  }
  // Never fails the boot: purchases stay unavailable and it retries (see there).
  await startPeablePersonalRuntime();

  // The storage adapter's product row, before any upload reads a capacity: an
  // unregistered product fails every capacity read closed. Idempotent; never
  // fails the boot (a read-only freeze logs and the next boot registers).
  await ensureStorageProductRegistered();

  // Repair legacy empty allowlists first, then publish one complete registry
  // snapshot. Startup fails closed if that authoritative read is unavailable.
  // The repair is a write a read-only database (a cutover's freeze) refuses;
  // the read below still works, so a task started in the freeze serves with
  // the rows as they are and the next boot repairs them.
  await tolerateReadOnlyAtBoot('Official redirect URI repair', reconcileOfficialRedirectUris);
  await refreshOriginRegistry({ required: true });

  await registerOxyOneAccessCatalogue().catch((error: unknown) => {
    logger.error('Oxy One access catalogue registration failed', { error });
  });

  // Seed the baseline Oxy Conduct Policy (idempotent, and NOT an upsert of
  // the values — a published policy version is immutable, so an existing
  // document is left untouched). Without it the bridge rejects every event
  // naming that version rather than silently applying today's tuning.
  // Only a new policy version inserts; in a read-only freeze that insert is
  // refused and the next boot seeds it (tolerateReadOnlyAtBoot).
  await tolerateReadOnlyAtBoot('Baseline conduct policy seed', () =>
    moderationEthosService.seedBaselinePolicy({
      policyVersion: BASELINE_OXY_CONDUCT_POLICY_VERSION,
      severityRules: BASELINE_SEVERITY_RULES,
      conductFamilies: BASELINE_CONDUCT_FAMILIES,
      repetitionMultipliers: BASELINE_REPETITION_MULTIPLIERS,
      repetitionWindowDays: BASELINE_REPETITION_WINDOW_DAYS,
      multiFindingSecondaryShare: BASELINE_MULTI_FINDING_SECONDARY_SHARE,
      multiFindingCap: BASELINE_MULTI_FINDING_CAP,
      standingThresholds: BASELINE_STANDING_THRESHOLDS,
    }),
  );

  // The Digital Services Coordinators an authority order may come from (idempotent upsert of
  // config/authoritySeed.ts). Seeding grants nothing: an authority sends orders only after a
  // callback through its published contact was recorded.
  await tolerateReadOnlyAtBoot('Authority registry seed', () => seedAuthorityRegistry());

  // Periodically re-tally / expire stale civic validation requests. Unref'd
  // so it never keeps the process alive; failures are logged, never thrown.
  schedulePeriodicJob({
    failureMessage: 'Civic validation sweep failed',
    intervalMs: VALIDATION_SWEEP_INTERVAL_MS,
    run: async () => {
      await sweepValidations();
    },
  });

  // Periodically open random personhood audits (Fase 3) for a sample of
  // confirmed real persons — REUSES the validator jury; a failed audit
  // triggers the staking slash cascade. Unref'd + failures logged, like the
  // validation sweep above.
  schedulePeriodicJob({
    failureMessage: 'Civic personhood audit sweep failed',
    intervalMs: PERSONHOOD_AUDIT_SWEEP_INTERVAL_MS,
    run: async () => {
      await sweepPersonhoodAudits();
    },
  });

  // Periodically re-probe registered user nodes (F5a) so the cached liveness
  // badge stays current WITHOUT any request ever touching a node. All probes
  // are SSRF-safe `safeFetch`es. Unref'd + failures logged, like the sweeps
  // above.
  schedulePeriodicJob({
    failureMessage: 'User-node liveness sweep failed',
    intervalMs: NODE_LIVENESS_SWEEP_INTERVAL_MS,
    run: async () => {
      await sweepNodeLiveness();
    },
  });

  // Expire timed follow relationships whose `expiresAt` has passed. Routed
  // through `expireDueFollows` so removals emit events and update the account
  // graph exactly like a manual unfollow.
  schedulePeriodicJob({
    failureMessage: 'Follow expiry sweep failed',
    intervalMs: FOLLOW_EXPIRY_SWEEP_INTERVAL_MS,
    run: async () => {
      await expireDueFollows();
    },
  });

  // Top up accounts that have fallen below their configured auto-recharge
  // threshold (issue #972 section 7.1). THIS registration is what stops
  // `autoRecharge.enabled` being a setting that reads as on and never fires —
  // the claim/charge/settle machinery is complete, and without a caller the
  // customer's balance would simply run out.
  //
  // It self-disables where it cannot work: with no `STRIPE_SECRET_KEY` the sweep
  // returns `processor-unconfigured` without touching an account, so a
  // development deployment logs one line per interval rather than an error per
  // candidate. Unref'd + failures logged, like the sweeps above.
  schedulePeriodicJob({
    failureMessage: 'Auto-recharge sweep failed',
    intervalMs: AUTO_RECHARGE_SWEEP_INTERVAL_MS,
    run: async () => {
      await runAutoRechargeSweep();
    },
  });

  // Release holds whose deadline has passed (issue #1015, #972 section 7.1).
  // A reservation is customer money withheld from the available balance before
  // a request runs, and `expireReservations` is the ONLY thing that gives it
  // back when the request dies somewhere the edge never observes. Without THIS
  // registration the hold is permanent: the balance stays depressed and the
  // customer is eventually refused with money apparently in hand.
  //
  // Overlapping runs cannot double-release, which is what makes a fixed
  // interval safe for a path that moves money: `expireReservations` serializes
  // on the account's balance row, re-reads the status under that lock, keys the
  // refund on the reservation id, and sits above a `reserved_balance >= 0`
  // check that refuses a second release outright. Its own doc comment has the
  // four layers in order, and the tests defeat them to prove each is real.
  //
  // One run releases at most `expireReservations`' default limit, so a large
  // backlog drains over several ticks rather than in one long transaction.
  // Unref'd + failures logged, like the sweeps above.
  schedulePeriodicJob({
    failureMessage: 'Reservation expiry sweep failed',
    intervalMs: RESERVATION_EXPIRY_SWEEP_INTERVAL_MS,
    run: async () => {
      const released = await expireReservations();
      if (released.length > 0) {
        logger.info('Released expired inference reservations', { count: released.length });
      }
    },
  });

  // Enforce the declared row retentions (issue #1015). `db/expiry.ts` names every
  // table and its window, including the ninety days `api_key_usage_events` and
  // `inference_usage_events` are documented to keep; this interval is what
  // makes those windows a fact rather than a claim, so the ninety days is a
  // privacy statement the database can actually honour.
  //
  // A run that hits the per-table batch ceiling reports `truncated` and leaves
  // the remainder for the next one. That is logged rather than swallowed: one
  // truncated table is a large backlog draining, the same table truncating
  // every hour is the sweep losing ground. Unref'd + failures logged.
  schedulePeriodicJob({
    failureMessage: 'Retention sweep failed',
    intervalMs: EXPIRY_SWEEP_INTERVAL_MS,
    run: async () => {
      const results = await sweepAllExpiredRows(getDb(), EXPIRY_SWEEP_TARGETS);
      const remaining = results.filter((result) => result.truncated);
      if (remaining.length > 0) {
        logger.warn('Retention sweep hit its batch ceiling; rows remain', {
          tables: remaining.map((result) => result.table),
        });
      }
    },
  });

  // A platform credential issued pending (ADR 0058 R8) and never confirmed:
  // deleted once its QR's window or its ten minutes end, and a device it leaves
  // with nothing holding it signed out, so an account never stays signed in on
  // a machine whose setup lost its answer. Lookups already treat it as absent
  // (class A, `db/expiry.ts`); this bounds how long the device stays listed.
  // Unref'd + failures logged, like the sweeps above.
  schedulePeriodicJob({
    failureMessage: 'Unconfirmed platform credential sweep failed',
    intervalMs: UNCONFIRMED_PLATFORM_CREDENTIAL_SWEEP_INTERVAL_MS,
    run: async () => {
      const result = await deviceSessionService.sweepUnconfirmedPlatformCredentials();
      if (result.deleted > 0) {
        logger.info('Unconfirmed platform credentials swept', result);
      }
    },
  });

  // Notice an account whose inference spend in one hour jumped past a multiple of
  // its own trailing daily median (issue #972 sections 8 and 12). It RECORDS and
  // LOGS; it blocks nothing, on purpose — see `services/spendAnomaly.service.ts`
  // for why an automated hard stop on a spend multiple is the wrong trade, and
  // `spending_limits` for the mechanism a customer uses to say what they do want
  // refused. Unref'd + failures logged, like the two sweeps above.
  schedulePeriodicJob({
    failureMessage: 'Spend anomaly sweep failed',
    intervalMs: SPEND_ANOMALY_SWEEP_INTERVAL_MS,
    run: async () => {
      const result = await sweepSpendAnomalies();
      if (result.recorded > 0) {
        logger.info('Spend anomaly sweep recorded new signals', {
          recorded: result.recorded,
          observed: result.detected.length,
          thresholdMultiple: result.thresholdMultiple,
        });
      }
    },
  });

  // The TOKEN half of the same signal (issue #972 section 8). Separate from the
  // spend sweep above because they are separate claims over separate tables: a
  // token spike with flat spend is a retry loop or a prompt that grew, not a
  // switch to an expensive model. It RECORDS and LOGS and blocks nothing, for the
  // reason its own header gives at length. Unref'd + failures logged, like the
  // sweeps above.
  schedulePeriodicJob({
    failureMessage: 'Token anomaly sweep failed',
    intervalMs: TOKEN_ANOMALY_SWEEP_INTERVAL_MS,
    run: async () => {
      const result = await sweepTokenAnomalies();
      if (result.recorded > 0) {
        logger.info('Token anomaly sweep recorded new signals', {
          recorded: result.recorded,
          observed: result.detected.length,
          thresholdMultiple: result.thresholdMultiple,
        });
      }
    },
  });
  // Reconcile Oxy's record of processor payments against the processor's, one
  // window at a time (issue #972 workstream 16). Without THIS registration
  // "reconciliation drift" is a metric with no series behind it: every pass
  // would be one a staff member remembered to start.
  //
  // Safe on the N ECS tasks that all register it. `runScheduledReconciliation`
  // CLAIMS the window under an advisory lock before calling Stripe, so exactly
  // one task compares each window and the rest write nothing; a pass whose task
  // died is reclaimed after its lease, and a failed one is retried. The full
  // argument, including why this differs from the auto-recharge claim, is on the
  // function. With no `STRIPE_SECRET_KEY` it claims nothing and returns
  // `processor-unconfigured`. Unref'd + failures logged, like the sweeps above.
  schedulePeriodicJob({
    failureMessage: 'Reconciliation sweep failed',
    intervalMs: RECONCILIATION_SWEEP_INTERVAL_MS,
    run: async () => {
      const result = await runScheduledReconciliation();
      if (result.status === 'ran' && result.outcome.reconciled > 0) {
        logger.info('Reconciled a payment window', { ...result.outcome });
      }
    },
  });

  // Keep the model catalogue in step with what Kaana actually serves (owner
  // direction 2026-09-25: no hand-curated list). Every task registers; a
  // fleet-wide advisory lock lets one run at a time. A task without the Kaana
  // binding registers nothing. Failures are logged, never thrown.
  startKaanaCatalogueSyncSchedule();
  // What the shared topic catalogue learns from the content products report:
  // relations between topics, and merges of topics that are one (ADR 0060).
  // Every task registers; an advisory lock lets one run. Off: TOPIC_LEARNING_ENABLED=false.
  startTopicLearningSchedule();
  // Kaana's per-attempt upstream cost, read over its signed operator feed into
  // `inference_provider_cost_attempts` (#1526). Read-only; same edge key.
  startProviderCostFeedSchedule();
  // Grants for kaana.ai/v1 (Kaana ADR 0002): close the ones nothing settled,
  // and, once Kaana delivers settlements, read its outbox for any whose
  // delivery was lost. Idempotent per grant; failures logged.
  startKaanaSettlementSchedule();
  startMeteredReceiptReconciliationSchedule();
  // Cloudflare-hosted web apps' traffic for the dashboard, read keylessly from
  // Cloudflare's analytics with one read-only token. Every task registers; a
  // Redis compare-and-set cursor lets exactly one publish each window. Without
  // CLOUDFLARE_ANALYTICS_API_TOKEN (or REDIS_URL) it logs once and registers
  // nothing.
  startCloudflareWebActivityPoller();
  // Fills and verifies the folded people-search documents, one throttled batch
  // at a time across the fleet, until they are ready. `PEOPLE_SEARCH_BACKFILL=off`
  // pauses it.
  startPeopleSearchBackfillSchedule();

  warnIfOutboundRelayUnconfigured();

  // Start SMTP inbound server if enabled
  if (getEnvBoolean('SMTP_ENABLED', false)) {
    try {
      startSmtpInbound();
      logger.info('SMTP inbound server enabled');
    } catch (err) {
      logger.error(
        'SMTP inbound server failed to start',
        err instanceof Error ? err : new Error(String(err)),
      );
    }
  }

  // Drain the `follow_events` outbox. OFF unless this deployment asks for it:
  // acknowledging an event is a claim that its delivery happened, and the
  // handler set today observes rather than delivers. The WRITE is never gated —
  // events accumulate regardless, so switching the loop on later loses nothing.
  startFollowOutboxWorker();
  startNormalizedEventOutboxWorker();
  // Tell relying parties about account deletions (OxyHQ/Mention#1169). ON by
  // default: see `startAccountEventWebhookWorker`.
  startAccountEventWebhookWorker();
  // Tell CrowdSource who lives outside the EEA, who is under 14 and which
  // accounts are linked. Starts only where there is a workload identity.
  startIdentitySignalWorker();
  startAidReviewWorker();
  // Delete a deleted account's stored uploads (OxyHQ/Mention#1178). ON by
  // default: see `startStorageDeletionWorker`.
  startStorageDeletionWorker();
  // Collect applications' unused files and never-completed uploads (ADR 0043
  // D5). REPORT-ONLY by default: it acts once FILE_LIFECYCLE_MODE=enforce,
  // after an operator has reviewed a week of its reports.
  startFileLifecycleWorker();
  // Tell applications about the files they use (ADR 0043 D9). ON by default:
  // only applications that verified an endpoint have anything queued.
  startFileEventDeliveryWorker();
  // Verify completed large uploads and abort abandoned ones (ADR 0043 stage
  // 4b). ON by default: nothing to do until an application opens an upload.
  startFileUploadSessionWorker();
  // Send content-claim emails: the claimant's confirmation, and word to the
  // owners of what a takedown blocked (ADR 0043 D10). ON by default.
  startContentClaimNotificationWorker();
  // Statements of reasons and the other legal-moderation emails (DSA art. 17).
  startModerationMailWorker();
  // Repair partially applied moderation consequences — by the system, on a
  // schedule, never by a person choosing whose standing to touch.

  // Start background jobs: durable BullMQ scheduling when REDIS_URL is set,
  // otherwise the in-process cron fallback. Never throws. This is the email
  // maintenance (snooze, reminders, scheduled send, outbox): it runs here unless
  // `EMAIL_MAINTENANCE_ENABLED=false` hands it to the inbosh service.
  if (isEmailMaintenanceEnabled('platform')) {
    await startBackgroundJobs();
  } else {
    logger.info('Email maintenance disabled on this service (EMAIL_MAINTENANCE_ENABLED=false)');
  }

  // Start the F5b node-ingest subsystem (node → Oxy two-way sync): a
  // fleet-wide pull sweep + on-demand per-user ingests, BullMQ when REDIS_URL
  // is set else an in-process interval. All node I/O is background-only —
  // never in a request's read path. Never throws.
  await startNodeIngestJobs();

  // Publish the periodic transparency checkpoint: one signed Merkle
  // commitment to every subject's chain head, so anyone can prove their own
  // history was not rewritten or suppressed without trusting this server.
  // Never throws; a failed publish retries on the next tick.
  await startTransparencyCheckpointJobs();

  // The HTTP fleet only produces durable jobs. sharp/ffmpeg is consumed by the
  // standalone asset-variant worker, so media load cannot starve HTTP health
  // checks or multiply with API replica count.
  await startAssetVariantProducer();

  // Let active moderation consequences lapse on schedule. The ledger row
  // stays permanently; only the active risk decays, so a minor error does
  // not become a life sentence. Idempotent — a missed tick only delays a
  // recovery. Never throws.
  await startConductRiskExpiryJobs();

  // The daily Ethos threshold run (docs/ethos/dynamic-thresholds.md). It
  // measures always and moves nothing while scoring is off. Never throws.
  await startEthosThresholdJobs();
  // The clock of the legal-moderation flows: delayed notices, statutory reinstatements,
  // jury verdicts. Every task is a conditional write on a due timestamp, so a missed or
  // doubled tick never loses or repeats work. Never throws.
  await startLegalModerationSweepJobs();

  // Materialize `status = 'expired'` on lapsed subscriptions. Nothing is
  // deleted: the subscription record outlives its period. Entitlement never depends on this
  // running — every read derives expiry from `end_date` itself — so a missed
  // tick delays a label and nothing more. Never throws.
  await startSubscriptionExpiryJobs();

  // Re-mirror federated avatars whose last mirror failed and left the user
  // without a picture (`users.federation_avatar_retry_at`). Without it a failed
  // mirror is a permanent default avatar. Never throws.
  await startFederatedAvatarRetryJobs();

  await listen();
}

/**
 * Outbound relay readiness. Say it at boot: without a relay every send is
 * refused, and the failure is otherwise only discoverable by a user trying to
 * send a message and being told it was queued.
 */
function warnIfOutboundRelayUnconfigured(): void {
  if (!isOutboundRelayConfigured()) {
    logger.error(
      'Outbound email is DISABLED: SMTP_RELAY_HOST is unset. Every send will be refused with 503. ' +
        'Configure SMTP_RELAY_HOST/SMTP_RELAY_PORT/SMTP_RELAY_USER/SMTP_RELAY_PASS.',
    );
  }
}

function listen(): Promise<void> {
  return new Promise<void>((resolve) => {
    server.listen(PORT, '0.0.0.0', () => {
      logger.info(`Server running on port ${PORT}`, {
        database: 'connected',
      });
      resolve();
    });
  });
}

/**
 * The `inbosh` role's boot (`config/apiRole.ts`): the email backend only, after the
 * same database gate. It reads the origin registry (CORS and the socket need it) but
 * writes nothing the platform owns, starts none of the platform's schedules and
 * workers, and runs the email maintenance only when `EMAIL_MAINTENANCE_ENABLED=true`
 * says this is the service that owns it. The Inbox event outbox worker keeps its own
 * gate, `INBOX_EVENT_OUTBOX_WORKER_ENABLED`, and stays off unless set.
 */
async function bootstrapInbosh(): Promise<void> {
  await refreshOriginRegistry({ required: true });
  warnIfOutboundRelayUnconfigured();
  // Realtime: a write handled here emits through THIS process's Socket.IO, and the
  // clients are connected to the platform service. Only the shared Redis adapter
  // (above, same REDIS_URL as the platform service) carries that broadcast across;
  // without it the events reach nobody.
  if (!redis) {
    logger.error(
      'inbosh role without REDIS_URL: email realtime events will not reach clients connected to the platform service',
    );
  }
  if (isEmailMaintenanceEnabled('inbosh')) {
    await startBackgroundJobs();
  } else {
    logger.info('Email maintenance disabled on this service (inbosh role default)');
  }
  startNormalizedEventOutboxWorker();
  await listen();
}

// Only boot if this module is run directly.
if (require.main === module) {
  bootstrap().catch((error) => {
    logger.error('Failed to start server - database startup failed:', error);
    process.exit(1);
  });
}

export default server;
