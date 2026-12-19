import { integerCheck, utf16MinLength } from '@oxy.so/contracts';
import { hasServiceAuthority } from '../utils/serviceAuthority';
/**
 * Authenticated Oxy Updates publish/admin API (`/updates/v1/...`). Called by the
 * `oxy-ship` CLI (service token) and the console Updates tab (user bearer). No
 * CSRF — every write is bearer-authenticated (service JWT or user session token),
 * never an ambient cookie credential.
 *
 * Dual authorization, resolved per request against the target `applicationId`:
 *  - Service token: must carry the `updates:publish` scope AND its `appId` claim
 *    must equal the target application (a credential can only publish to its own
 *    app).
 *  - User bearer: must hold the `updates:manage` application permission, derived
 *    from the caller's effective account role over the app's owning account.
 */

import express from 'express';
import { and, eq, inArray, ne } from '@oxy.so/db/drizzle';
import { z } from 'zod';
import {
  assetInitRequestSchema,
  assetCompleteRequestSchema,
  createUpdateRequestSchema,
  rollbackRequestSchema,
  rollbackToEmbeddedRequestSchema,
  promoteRequestSchema,
  updateRolloutPatchSchema,
} from '@oxy.so/contracts';
import type { AuthRequest } from '../middleware/auth';
import { userOrServiceAuthMiddleware as authenticatePrincipal } from '../middleware/userOrServiceAuth';
import type { ServiceTokenPayload } from '../middleware/serviceToken';
import { rateLimit } from '../middleware/rateLimiter';
import { hashedIpKey } from '../utils/ipKey';
import { asyncHandler, sendSuccess } from '../utils/asyncHandler';
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '../utils/error';
import { logger } from '../utils/logger';
import { getDb } from '../config/postgres';
import { applications } from '../db/schema';
import { accountService } from '../services/account.service';
import { appPermissionsForAccountAccess } from '../utils/accountRoles';
import { resolveOperatorId } from '../middleware/operator';
import * as publishService from '../services/updates/publish.service';
import { listUpdateCheckCounts } from '../services/updates/checkCounts.service';
import { SEED_APPS } from '../scripts/seedOxyApplicationsSpecs';

const router = express.Router();

/** Request augmented by {@link authenticatePrincipal} with the resolved principal. */
interface UpdatesAdminRequest extends AuthRequest {
  serviceApp?: ServiceTokenPayload;
}

const writeLimiter = rateLimit({
  prefix: 'rl:updates:publish:',
  windowMs: 60 * 1000,
  max: 60,
  message: 'Too many update publish operations. Please slow down.',
  keyGenerator: (req: express.Request) => `updates:publish:${hashedIpKey(req)}`,
});

const readLimiter = rateLimit({
  prefix: 'rl:updates:read:',
  windowMs: 60 * 1000,
  max: 240,
  message: 'Too many update read operations. Please slow down.',
  keyGenerator: (req: express.Request) => `updates:read:${hashedIpKey(req)}`,
});

/**
 * Enforce that the authenticated principal may manage updates for
 * `applicationId`.
 *
 * There is no id-shape guard: an application id that names no row is a 404,
 * which Postgres answers for any string.
 */
async function authorizeForApp(req: UpdatesAdminRequest, applicationId: string): Promise<void> {
  if (req.serviceApp) {
    if (!hasServiceAuthority(req.serviceApp, 'updates:publish')) {
      throw new ForbiddenError('Missing required scope: updates:publish');
    }
    if (req.serviceApp.appId !== applicationId) {
      throw new ForbiddenError('Service credential is not authorized for this application');
    }
    return;
  }

  if (!req.user?._id) {
    throw new UnauthorizedError('Authentication required');
  }
  // The OPERATOR's access over the owning account. A session acting as the
  // organization that owns the application is not a member of itself.
  const operatorId = await resolveOperatorId(req);
  const [application] = await getDb()
    .select({ ownerAccountId: applications.ownerAccountId })
    .from(applications)
    .where(and(eq(applications.id, applicationId), ne(applications.status, 'deleted')));
  if (!application) {
    throw new NotFoundError('Application not found');
  }
  const access = await accountService.resolveEffectiveAccess(
    operatorId,
    application.ownerAccountId,
    req.sessionId,
  );
  if (!access) {
    throw new ForbiddenError('You do not have access to this application');
  }
  // From the caller's EFFECTIVE account access, never their role: a per-member
  // revoke has to reach this gate too (issue #978). `updates:manage` answers to
  // `apps:update` — publishing an OTA update replaces the code the app ships,
  // so a member whose `apps:update` was withdrawn cannot keep doing it.
  if (!appPermissionsForAccountAccess(access).includes('updates:manage')) {
    throw new ForbiddenError('Missing required permission: updates:manage');
  }
}

/** Parse a body against a contract schema, or throw a 400 ValidationError. */
function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ValidationError('Invalid request data', { details: result.error.issues });
  }
  return result.data;
}

router.use(authenticatePrincipal);

// ============================================================================
// Assets
// ============================================================================

router.post(
  '/assets/init',
  writeLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const body = parseBody(assetInitRequestSchema, req.body);
    await authorizeForApp(req, body.applicationId);
    const result = await publishService.initAssets(body.applicationId, body.assets);
    sendSuccess(res, result);
  }),
);

router.post(
  '/assets/complete',
  writeLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const body = parseBody(assetCompleteRequestSchema, req.body);
    await authorizeForApp(req, body.applicationId);
    const result = await publishService.completeAssets(body.applicationId, body.sha256s);
    sendSuccess(res, result);
  }),
);

// ============================================================================
// Updates
// ============================================================================

router.post(
  '/updates',
  writeLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const body = parseBody(createUpdateRequestSchema, req.body);
    await authorizeForApp(req, body.applicationId);
    const update = await publishService.createUpdate(body);
    sendSuccess(res, { update });
  }),
);

router.patch(
  '/updates/:updateId',
  writeLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const body = parseBody(updateRolloutPatchSchema, req.body);
    await authorizeForApp(req, body.applicationId);
    const update = await publishService.setRollout(
      body.applicationId,
      req.params.updateId,
      body.rolloutPercent,
    );
    sendSuccess(res, { update });
  }),
);

// ============================================================================
// Channel lifecycle
// ============================================================================

router.post(
  '/channels/:channel/rollback',
  writeLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const body = parseBody(rollbackRequestSchema, req.body);
    await authorizeForApp(req, body.applicationId);
    const result = await publishService.rollback(
      body.applicationId,
      req.params.channel,
      body.runtimeVersion,
      body.platform,
    );
    sendSuccess(res, result);
  }),
);

router.post(
  '/channels/:channel/rollback-to-embedded',
  writeLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const body = parseBody(rollbackToEmbeddedRequestSchema, req.body);
    await authorizeForApp(req, body.applicationId);
    const channel = await publishService.rollbackToEmbedded(
      body.applicationId,
      req.params.channel,
      body.runtimeVersion,
      body.platform,
    );
    sendSuccess(res, { channel });
  }),
);

router.post(
  '/channels/:channel/promote',
  writeLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const body = parseBody(promoteRequestSchema, req.body);
    await authorizeForApp(req, body.applicationId);
    const update = await publishService.promote(
      body.applicationId,
      body.updateId,
      body.toChannel ?? req.params.channel,
      body.rolloutPercent,
    );
    sendSuccess(res, { update });
  }),
);

// ============================================================================
// Reads
// ============================================================================

/** Shared query schema for the read endpoints — applicationId is required. */
const readQuerySchema = z.object({
  applicationId: z.string().check(utf16MinLength(1)),
  runtimeVersion: z.string().check(utf16MinLength(1)).optional(),
  platform: z.enum(['ios', 'android']).optional(),
  limit: z.coerce.number().check(integerCheck()).positive().max(200).optional(),
});

router.get(
  '/channels',
  readLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const query = parseBody(readQuerySchema, req.query);
    await authorizeForApp(req, query.applicationId);
    const channels = await publishService.listChannels(query.applicationId);
    sendSuccess(res, { channels });
  }),
);

router.get(
  '/channels/:channel/updates',
  readLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const query = parseBody(readQuerySchema, req.query);
    await authorizeForApp(req, query.applicationId);
    const updates = await publishService.listUpdates(
      query.applicationId,
      req.params.channel,
      query.runtimeVersion,
      query.platform,
      query.limit,
    );
    sendSuccess(res, { updates });
  }),
);

router.get(
  '/updates',
  readLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const query = parseBody(readQuerySchema, req.query);
    await authorizeForApp(req, query.applicationId);
    const updates = await publishService.listUpdates(
      query.applicationId,
      undefined,
      query.runtimeVersion,
      query.platform,
      query.limit,
    );
    sendSuccess(res, { updates });
  }),
);

const checkCountsQuerySchema = z.object({
  applicationId: z.string().check(utf16MinLength(1)),
  days: z.coerce.number().check(integerCheck()).positive().max(90).optional(),
});

/**
 * Whether a service token may read `applicationId`'s check counts as a sibling:
 * its own application is one of Oxy's (the registry, `SEED_APPS`) and both
 * applications are owned by the same account, read live. One product split
 * across two applications (Gemies' backend and the Alia and Gemies apps) can
 * then tell how many of its devices still run an old update. Counts only: every
 * other route here still takes the app's own token.
 */
async function isSiblingCountsReader(
  serviceApp: ServiceTokenPayload,
  applicationId: string,
): Promise<boolean> {
  const reader = serviceApp.appId;
  if (!reader || reader === applicationId) return false;
  if (!SEED_APPS.some((spec) => spec.id === reader)) return false;
  if (!hasServiceAuthority(serviceApp, 'updates:publish')) return false;
  const rows = await getDb()
    .select({ id: applications.id, ownerAccountId: applications.ownerAccountId })
    .from(applications)
    .where(
      and(inArray(applications.id, [reader, applicationId]), ne(applications.status, 'deleted')),
    );
  const owner = (id: string) => rows.find((row) => row.id === id)?.ownerAccountId;
  return owner(reader) !== undefined && owner(reader) === owner(applicationId);
}

/**
 * How many manifest checks the application's devices made per day, by runtime
 * version and the update they run (`update_check_counts`): whether an old update
 * is still out there. Counts only, never a device. Gated like every read here:
 * the owning account's roles (`updates:manage`), or the app's own service token;
 * and, for these counts alone, a first-party sibling's ({@link isSiblingCountsReader}).
 */
router.get(
  '/check-counts',
  readLimiter,
  asyncHandler(async (req: UpdatesAdminRequest, res) => {
    const query = parseBody(checkCountsQuerySchema, req.query);
    if (!(req.serviceApp && (await isSiblingCountsReader(req.serviceApp, query.applicationId)))) {
      await authorizeForApp(req, query.applicationId);
    }
    const counts = await listUpdateCheckCounts(query.applicationId, query.days ?? 14);
    sendSuccess(res, { counts });
  }),
);

logger.debug('Oxy Updates admin routes registered');

export default router;
