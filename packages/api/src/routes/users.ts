import { withColorPalettes } from '../services/colorPalettes.service';
import { hasServiceAuthority } from '../utils/serviceAuthority';
import type { NamedRouteParams } from '../types/routeParams';
/**
 * User Routes
 *
 * RESTful API routes for user management, following enterprise-grade patterns:
 * - Separation of concerns (routes -> service -> model)
 * - Consistent error handling
 * - Standardized response formats
 * - Comprehensive validation
 * - Proper logging
 */

import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  callerAppProfileOverlays,
  showAsCallerApplication,
  shownWith,
} from '../utils/callerAppProfile';
import { eq } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { users } from '../db/schema/users';
import { authMiddleware, serviceAuthMiddleware, type ServiceAuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';
import { asyncHandler, sendSuccess, sendPaginated } from '../utils/asyncHandler';
import { FOLLOW_GRAPH_SORTS, isFollowGraphSort, type FollowGraphSort } from '../types/user.types';
import {
  ApiError,
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
  ConflictError,
  BadRequestError,
} from '../utils/error';
import { readProfilePersonalization } from '../services/profilePersonalization.service';
import { userService } from '../services/user.service';
import { announceDefaultProfileChange } from '../services/appProfileEvents.service';
import type { AppProfileField } from '@oxy.so/contracts';
import {
  upsertAutomatedAccount,
  type AutomatedAccountFields,
} from '../services/accountCreation.service';
import graphCache from '../utils/graphCache';
import { assetService } from '../services/assetServiceSingleton';
import { UsersController } from '../controllers/users.controller';
import { resolveUserIdToObjectId, isAccountIdFormat } from '../utils/validation';
import userCache from '../utils/userCache';
import SignatureService from '../services/signature.service';
import { requireFirstPartyDeviceAccess } from '../middleware/firstPartyDeviceAccess';
import { isTotpEnabled, verifySecondFactor } from '../services/totp.service';
import { verifyAccountReauth } from '../services/reauth.service';
import { deleteAccount } from '../services/accountDeletion.service';
import {
  assertOrganizationChoicesValid,
  checkDeletionOrganizations,
} from '../services/organizationSuccession.service';
import { validate } from '../middleware/validate';
import {
  optionalUserOrServiceAuth,
  resolveViewerId,
  type OptionalUserOrServiceRequest,
} from '../middleware/optionalAuth';
import {
  searchUsersBodySchema,
  deleteAccountSchema,
  type DeleteAccountBody,
  identityExportQuerySchema,
  updatePrivacyBodySchema,
  usersByIdsBodySchema,
  type UsersByIdsInclude,
} from '../schemas/users.schemas';
import { sanitizePlainText } from '../utils/sanitize';
import { rateLimit } from '../middleware/rateLimiter';
import { hashedIpKey } from '../utils/ipKey';
import { buildExportBundle } from '../services/identityExport.service';
import { SIGN_IN_ERROR_CODES, exportBundleSchema } from '@oxy.so/contracts';

// Types
interface AuthRequest extends Request<NamedRouteParams> {
  user?: {
    id: string;
  };
}

interface PaginationQuery {
  limit?: string;
  offset?: string;
}

/** Pagination plus the follow-graph `sort` accepted by the list endpoints. */
interface FollowGraphQuery extends PaginationQuery {
  sort?: string;
}

// Maximum number of users that can be followed in a single bulk request.
const MAX_BULK_FOLLOW = 200;

const getUserIdsFromRequestBody = (body: unknown): unknown => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return undefined;
  }

  return (body as { userIds?: unknown }).userIds;
};

import { PAGINATION } from '../utils/constants';
import { MAX_MUTUAL_IDS, MAX_FOLLOWS_OF_FOLLOWS_IDS } from '../utils/recommendationWeights';
import { federationService, storedAvatarFileId } from '../services/federation.service';
import { isPublicGraphTarget } from '../utils/profileQuery';
import { sendIfDatabaseReadOnly } from '../utils/databaseReadOnly';

// Initialize router and controller
const router = Router();
router.use((req, res, next) => {
  // Reading/editing one's own profile does not authorize product activity.
  // Supervision is a separate protected policy; changing DOB cannot remove it.
  if (req.path === '/me' && ['GET', 'PUT'].includes(req.method))
    res.locals.supervisedSelfOperation = true;
  next();
});
const usersController = new UsersController();

// ============================================================================
// Middleware
// ============================================================================

/** 404 when the target user is archived, restricted, or private — same gate as /similar. */
async function assertDiscoverableTargetUser(userId: string): Promise<void> {
  const user = await userService.getPublicUserById(userId);
  if (!isPublicGraphTarget(user)) {
    throw new NotFoundError('User not found');
  }
}

/**
 * Resolves the userId parameter (account id or publicKey) to the account id and
 * stores it back in req.params.userId.
 */
const resolveUserId = async (
  req: Request<NamedRouteParams>,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { userId } = req.params;

    if (!userId) {
      res.status(400).json({
        error: 'BAD_REQUEST',
        message: 'User ID is required',
      });
      return;
    }

    // Resolve userId (ObjectId or publicKey) to ObjectId
    const resolvedObjectId = await resolveUserIdToObjectId(userId);

    // Store the resolved ObjectId back in params for route handlers
    req.params.userId = resolvedObjectId;

    next();
  } catch (error) {
    if (sendIfDatabaseReadOnly(res, error)) return;
    if (error instanceof BadRequestError) {
      res.status(400).json({
        error: 'BAD_REQUEST',
        message: error.message,
      });
      return;
    }
    if (error instanceof NotFoundError) {
      res.status(404).json({
        error: 'NOT_FOUND',
        message: error.message,
      });
      return;
    }
    logger.error(
      'Error resolving user ID',
      error instanceof Error ? error : new Error(String(error)),
    );
    res.status(500).json({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'Error resolving user ID',
    });
  }
};

/**
 * Validates pagination query parameters
 */
const validatePagination = (req: Request, res: Response, next: NextFunction): void => {
  const query = req.query as PaginationQuery;
  const limit = query.limit ? Number.parseInt(query.limit, 10) : undefined;
  const offset = query.offset ? Number.parseInt(query.offset, 10) : undefined;

  if (limit !== undefined && (isNaN(limit) || limit < 0)) {
    res.status(400).json({
      error: 'BAD_REQUEST',
      message: 'Invalid limit parameter',
    });
    return;
  }

  if (offset !== undefined && (isNaN(offset) || offset < 0)) {
    res.status(400).json({
      error: 'BAD_REQUEST',
      message: 'Invalid offset parameter',
    });
    return;
  }

  next();
};

/** Validates compatibility sort values. Every accepted value uses the same
 * stable, non-chronological service order; old clients cannot opt into chronology.
 */
const validateFollowGraphSort = (req: Request, res: Response, next: NextFunction): void => {
  const { sort } = req.query as FollowGraphQuery;

  if (sort !== undefined && !isFollowGraphSort(sort)) {
    res.status(400).json({
      error: 'INVALID_SORT',
      message: `sort must be one of: ${FOLLOW_GRAPH_SORTS.join(', ')}`,
    });
    return;
  }

  next();
};

/** Read the validated `sort` off a request. Undefined ⇒ the service default. */
const readFollowGraphSort = (req: Request): FollowGraphSort | undefined => {
  const { sort } = req.query as FollowGraphQuery;
  return isFollowGraphSort(sort) ? sort : undefined;
};

/**
 * Ensures authenticated user owns the resource or is authorized
 * Note: This middleware should be used after resolveUserId, so req.params.userId is already an ObjectId
 * We need to resolve req.user.id (which might be a publicKey) to ObjectId for comparison
 */
const requireOwnership = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const userId = req.params.userId; // Already resolved to ObjectId by resolveUserId middleware
    const currentUserId = req.user?.id;

    if (!currentUserId) {
      throw new UnauthorizedError('Authentication required');
    }

    // Resolve current user's ID to ObjectId for comparison (it might be a publicKey)
    const currentUserObjectId = await resolveUserIdToObjectId(currentUserId);

    if (userId !== currentUserObjectId) {
      throw new ForbiddenError('Not authorized to access this resource');
    }

    next();
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      throw error;
    }
    logger.error(
      'Error in requireOwnership middleware',
      error instanceof Error ? error : new Error(String(error)),
    );
    throw new ForbiddenError('Error validating ownership');
  }
};

// ============================================================================
// Routes
// ============================================================================

/**
 * @openapi
 * /users/me:
 *   get:
 *     tags:
 *       - Users
 *     summary: Get the current authenticated user
 *     description: >
 *       Returns the full profile for the bearer-token holder, including
 *       privacy settings, identity flags, and connected account types. This
 *       is the canonical "who am I" endpoint that every Oxy app calls on
 *       startup.
 *     responses:
 *       200:
 *         description: Current user profile.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/User'
 *             examples:
 *               success:
 *                 value:
 *                   id: 64f7c2a1b8e9d3f4a1c2b3d4
 *                   username: alice
 *                   name:
 *                     first: Alice
 *                     last: Example
 *                   description: Coffee, code, and open source.
 *                   type: local
 *                   _count:
 *                     followers: 42
 *                     following: 17
 *                   createdAt: '2024-01-15T12:34:56.789Z'
 *                   updatedAt: '2025-05-12T09:00:00.000Z'
 *       401:
 *         description: Missing or invalid bearer token.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get(
  '/me',
  authMiddleware,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (!req.user?.id) {
      throw new UnauthorizedError('Authentication required');
    }

    const user = await userService.getCurrentUser(req.user.id);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    logger.debug('GET /users/me', { userId: req.user.id });
    res.set('Cache-Control', 'no-store');
    sendSuccess(
      res,
      await withColorPalettes(
        {
          ...userService.formatUserResponse(user, undefined, { includePrivateFields: true }),
          personalization: await readProfilePersonalization(req.user.id),
        },
        { theme: true },
      ),
    );
  }),
);

/** The presentation field each `PUT /users/me` key changes: what applications showing the Oxy default must hear about. */
const DEFAULT_PROFILE_FIELD_OF_KEY: ReadonlyMap<string, AppProfileField> = new Map([
  ['bio', 'bio'],
  ['description', 'bio'],
  ['avatar', 'avatar'],
  ['name', 'displayName'],
  ['linksMetadata', 'links'],
]);

/**
 * Announce a write of the account's DEFAULT profile (best-effort, after it committed):
 * a failed announcement never fails the edit the person just made.
 */
async function announceDefaultProfileWrite(
  userId: string,
  body: Record<string, unknown>,
): Promise<void> {
  const fields = [
    ...new Set(
      Object.keys(body).flatMap((key) => {
        const field = DEFAULT_PROFILE_FIELD_OF_KEY.get(key);
        return field ? [field] : [];
      }),
    ),
  ];
  if (fields.length === 0) return;
  try {
    await announceDefaultProfileChange({ userId, fields });
  } catch (error) {
    logger.warn('Default profile change could not be announced', {
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * @openapi
 * /users/me:
 *   put:
 *     tags:
 *       - Users
 *     summary: Update the current authenticated user
 *     description: >
 *       Partial profile update for the authenticated user. Only fields
 *       supplied in the body are touched — missing fields keep their existing
 *       values. The server enforces uniqueness on `email` and `username`;
 *       conflicts return 409. Always invalidates the in-memory user cache so
 *       the next read returns the updated record.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               username:
 *                 type: string
 *                 minLength: 3
 *                 maxLength: 30
 *                 pattern: '^[a-z0-9]+(?:[-_][a-z0-9]+)*$'
 *                 description: >-
 *                   An account of kind `bot` carries one further rule the pattern
 *                   cannot express: its username must END IN `bot`, so `aliabot`
 *                   and `alia-bot` qualify. Every other kind is held to the pattern
 *                   alone. A username is lowercase: one with a capital letter is
 *                   refused with the error code `USERNAME_NOT_LOWERCASE`, never
 *                   folded.
 *                 example: alice
 *               name:
 *                 type: object
 *                 properties:
 *                   first:
 *                     type: string
 *                     example: Alice
 *                   last:
 *                     type: string
 *                     example: Example
 *               bio:
 *                 type: string
 *                 description: >-
 *                   The account's default bio, shown wherever an application does not
 *                   hold a bio of its own. An empty string clears it. For one release
 *                   `description` is its deprecated mirror: a write naming either key
 *                   stores the same sanitised text in both (`bio` wins when both are
 *                   sent and differ), and responses carry both.
 *                 example: Updated bio.
 *               description:
 *                 type: string
 *                 deprecated: true
 *                 description: Deprecated mirror of `bio`; send `bio`.
 *                 example: Updated bio.
 *               avatar:
 *                 type: string
 *                 description: >-
 *                   Asset ID or absolute URL; an empty string clears it. When it
 *                   is the account's own file, Oxy Accounts references it (ADR
 *                   0043) — the file is in use — and the reference of the avatar
 *                   it replaces or clears is removed (that file is then not in
 *                   use, never trashed).
 *                 example: 64f7c2a1b8e9d3f4a1c2b3d4
 *           examples:
 *             rename:
 *               summary: Update the display name
 *               value:
 *                 name:
 *                   first: Alice
 *                   last: Example
 *     responses:
 *       200:
 *         description: Updated user profile.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/User'
 *       400:
 *         description: Validation failed.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Missing or invalid bearer token.
 *       409:
 *         description: Email or username conflict.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.put(
  '/me',
  authMiddleware,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (!req.user?.id) {
      throw new UnauthorizedError('Authentication required');
    }

    // Validate request body
    if (!req.body || typeof req.body !== 'object') {
      throw new BadRequestError('Invalid request body');
    }

    logger.debug('PUT /users/me', {
      userId: req.user.id,
      updateFields: Object.keys(req.body),
    });

    try {
      const updatedUser = await userService.updateUserProfile(req.user.id, req.body, req);

      // Profile media (avatar/banner) must be publicly viewable: an <img> can't
      // send a bearer token, so a private asset renders as a 403 placeholder.
      // Promote owned assets set as profile media to public (owner-gated,
      // best-effort — never blocks the profile update).
      for (const field of ['avatar', 'banner', 'coverPhoto'] as const) {
        const mediaFileId = (req.body as Record<string, unknown>)[field];
        if (typeof mediaFileId === 'string' && mediaFileId) {
          await assetService.ensureOwnedAssetPublic(mediaFileId, req.user.id);
        }
      }

      logger.info('User profile updated', {
        userId: req.user.id,
        updatedFields: Object.keys(req.body),
      });

      await announceDefaultProfileWrite(req.user.id, req.body as Record<string, unknown>);

      res.set('Cache-Control', 'no-store');
      sendSuccess(
        res,
        await withColorPalettes(
          {
            ...userService.formatUserResponse(updatedUser, undefined, {
              includePrivateFields: true,
            }),
            personalization: await readProfilePersonalization(req.user.id),
          },
          { theme: true },
        ),
      );
    } catch (error) {
      // Handle known errors from service layer
      if (error instanceof Error) {
        if (error.message === 'Username already exists') {
          throw new ConflictError('Username already exists', {
            field: 'username',
            value: req.body.username,
          });
        }
        if (error.message === 'User not found') {
          throw new NotFoundError('User not found');
        }
      }
      throw error;
    }
  }),
);

/**
 * POST /users/follow/bulk
 *
 * Follow many users in a single request. Follow-only and idempotent — users
 * already followed stay followed and are never unfollowed. One bad/invalid id
 * never fails the whole batch; every supplied id gets a per-target result.
 *
 * Registered BEFORE the `/:userId` param routes so Express never treats
 * `follow` as a `:userId` value.
 *
 * @body {string[]} userIds - Target user ids to follow (max MAX_BULK_FOLLOW).
 * @returns {object} `{ message, results, followedCount }` where `results` is a
 *   per-target list of `{ userId, success, alreadyFollowing }` and
 *   `followedCount` counts only NEWLY created follows.
 */
router.post(
  '/follow/bulk',
  authMiddleware,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const currentUserId = req.user?.id;

    if (!currentUserId) {
      throw new UnauthorizedError('Authentication required');
    }

    const userIds = getUserIdsFromRequestBody(req.body);

    if (!Array.isArray(userIds)) {
      throw new BadRequestError('userIds must be an array');
    }
    if (userIds.length === 0) {
      throw new BadRequestError('userIds must not be empty');
    }
    if (userIds.length > MAX_BULK_FOLLOW) {
      throw new BadRequestError(`Cannot follow more than ${MAX_BULK_FOLLOW} users at once`);
    }

    const result = await userService.bulkFollow(currentUserId, userIds);

    logger.info('Users bulk followed', {
      currentUserId,
      requested: userIds.length,
      followedCount: result.followedCount,
    });

    sendSuccess(res, {
      message: 'Bulk follow processed',
      results: result.results,
      followedCount: result.followedCount,
    });
  }),
);

/**
 * POST /users/unfollow/bulk
 *
 * Unfollow many users in a single request. Unfollow-only and idempotent — ids
 * that are not currently followed are left untouched and reported as already in
 * the desired (not-following) state. One bad/invalid id never fails the whole
 * batch; every supplied id gets a per-target result.
 *
 * Registered BEFORE the `/:userId` param routes so Express never treats
 * `unfollow` as a `:userId` value.
 *
 * @body {string[]} userIds - Target user ids to unfollow (max MAX_BULK_FOLLOW).
 * @returns {object} `{ message, results, unfollowedCount }` where `results` is a
 *   per-target list of `{ userId, success, wasFollowing }` and `unfollowedCount`
 *   counts only follows that were actually removed.
 */
router.post(
  '/unfollow/bulk',
  authMiddleware,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const currentUserId = req.user?.id;

    if (!currentUserId) {
      throw new UnauthorizedError('Authentication required');
    }

    const userIds = getUserIdsFromRequestBody(req.body);

    if (!Array.isArray(userIds)) {
      throw new BadRequestError('userIds must be an array');
    }
    if (userIds.length === 0) {
      throw new BadRequestError('userIds must not be empty');
    }
    if (userIds.length > MAX_BULK_FOLLOW) {
      throw new BadRequestError(`Cannot unfollow more than ${MAX_BULK_FOLLOW} users at once`);
    }

    const result = await userService.bulkUnfollow(currentUserId, userIds);

    logger.info('Users bulk unfollowed', {
      currentUserId,
      requested: userIds.length,
      unfollowedCount: result.unfollowedCount,
    });

    sendSuccess(res, {
      message: 'Bulk unfollow processed',
      results: result.results,
      unfollowedCount: result.unfollowedCount,
    });
  }),
);

/**
 * POST /users/follow-status/bulk
 *
 * Resolve the authenticated viewer's follow status for MANY target users in a
 * single request. Built for list UIs (a page of N FollowButtons) that would
 * otherwise fire N `GET /users/:id/follow-status` calls — this collapses them
 * into one round-trip served by a single indexed query.
 *
 * Registered BEFORE the `/:userId` param routes so Express never treats
 * `follow-status` as a `:userId` value.
 *
 * @body {string[]} userIds - Target user ids to check (max MAX_BULK_FOLLOW).
 * @returns {{ statuses: Record<string, boolean> }} Every requested id mapped to
 *   whether the viewer follows it; unknown/unfollowed ids are `false`.
 */
router.post(
  '/follow-status/bulk',
  authMiddleware,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const currentUserId = req.user?.id;

    if (!currentUserId) {
      throw new UnauthorizedError('Authentication required');
    }

    const userIds = getUserIdsFromRequestBody(req.body);

    if (!Array.isArray(userIds)) {
      throw new BadRequestError('userIds must be an array');
    }
    if (userIds.length === 0) {
      throw new BadRequestError('userIds must not be empty');
    }
    if (userIds.length > MAX_BULK_FOLLOW) {
      throw new BadRequestError(
        `Cannot request more than ${MAX_BULK_FOLLOW} follow statuses at once`,
      );
    }

    const statuses = await userService.getFollowingStatuses(currentUserId, userIds);

    logger.debug('POST /users/follow-status/bulk', {
      currentUserId,
      requested: userIds.length,
    });

    sendSuccess(res, { statuses });
  }),
);

/**
 * POST /users/by-ids
 *
 * Batch-resolve PUBLIC user DTOs for up to 100 ids in a single round-trip.
 * Returns an array of the SAME shape as `GET /users/:id` — canonical
 * `name.displayName` (server-owned) plus `_count: { followers, following }` for
 * every resolved user. Built for server-to-server feed/notification hydration so
 * consumers (Mention) avoid N+1 single-user fetches.
 *
 * Registered BEFORE the `/:userId` param routes so Express never treats
 * `by-ids` as a `:userId` value.
 *
 * Auth: optional dual-auth — accepts a service token (the server-to-server case
 * Mention uses), a user session, or an anonymous caller. The payload is exactly
 * the already-public `GET /users/:id` profile data, so no scope is required and
 * no viewer-specific fields are returned. ids that are not valid ObjectIds (or
 * match no user) are dropped from the result.
 *
 * @body {string[]} ids - User ids to resolve (1..100; 400 if empty or > 100).
 * @returns {PublicUserProfile[]} Resolved public user DTOs (order not guaranteed).
 */
router.post(
  '/by-ids',
  optionalUserOrServiceAuth,
  validate({ body: usersByIdsBodySchema }),
  asyncHandler(async (req, res) => {
    const { ids, include } = req.body as { ids: string[]; include?: UsersByIdsInclude[] };

    // The caller's overrides of the ids asked for, read beside the users (no serial round trip added).
    const [users, overlays] = await Promise.all([
      userService.getUsersByIds(ids, include),
      callerAppProfileOverlays(req, res, ids),
    ]);

    logger.debug('POST /users/by-ids', {
      requested: ids.length,
      resolved: users.length,
      include: include ?? 'all',
    });
    // The calling application's own override, as `GET /profiles/username/:username` answers it.
    sendSuccess(
      res,
      users.map((user) => shownWith(user, overlays)),
    );
  }),
);

/**
 * GET /users/mutual-ids
 *
 * The authenticated VIEWER's OWN mutual-follow user ids — the accounts the viewer
 * follows that ALSO follow the viewer back. Lean, ids-only, bounded payload built
 * to SEED Mention's "Mutuals" feed (which then hydrates and ranks the posts
 * itself), so it returns bare ids rather than the hydrated DTOs of
 * `GET /users/:userId/mutuals` ("followers you know" about ANOTHER profile).
 *
 * The viewer is derived SERVER-SIDE from the auth token via `resolveViewerId`
 * (the same dual-auth as `/mutuals` and `/by-ids`) — never a client-supplied id,
 * and there is no `:userId` param to spoof (anti-IDOR). OPTIONAL semantics: an
 * anonymous caller (or a service token with no user context) has no "you follow"
 * set → `{ data: [] }`.
 *
 * Registered BEFORE the `/:userId` param routes so Express never treats
 * `mutual-ids` as a `:userId` value.
 *
 * @query {number} limit - Max ids to return (capped at MAX_MUTUAL_IDS).
 * @returns {{ data: string[] }} The viewer's mutual-follow user ids.
 */
router.get(
  '/mutual-ids',
  optionalUserOrServiceAuth,
  validatePagination,
  asyncHandler(async (req: OptionalUserOrServiceRequest, res: Response) => {
    // Viewer is always the authenticated principal — never a client param.
    const viewerId = resolveViewerId(req);
    const { limit } = req.query as PaginationQuery;

    const parsedLimit = limit
      ? Math.min(Number.parseInt(limit, 10), MAX_MUTUAL_IDS)
      : MAX_MUTUAL_IDS;

    const ids = await userService.getMutualUserIds(viewerId, { limit: parsedLimit });

    logger.debug('GET /users/mutual-ids', {
      viewerId,
      limit: parsedLimit,
      count: ids.length,
    });

    sendSuccess(res, ids);
  }),
);

/**
 * GET /users/follows-of-follows-ids
 *
 * The authenticated VIEWER's bounded "follows-of-follows" user ids — the union
 * of the accounts followed by the accounts the viewer follows (a two-hop walk of
 * the follow graph), MINUS the viewer's own follows and the viewer themselves.
 * Lean, ids-only, bounded payload built to SEED Mention's friends-of-friends
 * feed (which then hydrates and ranks the posts itself), so it returns bare ids
 * rather than hydrated DTOs. Candidates are ordered by frequency (accounts
 * followed by more of the viewer's follows first), then recency.
 *
 * The viewer is derived SERVER-SIDE from the auth token via `resolveViewerId`
 * (the same dual-auth as `/mutual-ids` and `/by-ids`) — never a client-supplied
 * id, and there is no `:userId` param to spoof (anti-IDOR). OPTIONAL semantics:
 * an anonymous caller (or a service token with no user context) has no "you
 * follow" set → `{ data: [] }`.
 *
 * Registered BEFORE the `/:userId` param routes so Express never treats
 * `follows-of-follows-ids` as a `:userId` value.
 *
 * @query {number} limit - Max ids to return (capped at MAX_FOLLOWS_OF_FOLLOWS_IDS).
 * @returns {{ data: string[] }} The viewer's follows-of-follows user ids.
 */
router.get(
  '/follows-of-follows-ids',
  optionalUserOrServiceAuth,
  validatePagination,
  asyncHandler(async (req: OptionalUserOrServiceRequest, res: Response) => {
    // Viewer is always the authenticated principal — never a client param.
    const viewerId = resolveViewerId(req);
    const { limit } = req.query as PaginationQuery;

    const parsedLimit = limit
      ? Math.min(Number.parseInt(limit, 10), MAX_FOLLOWS_OF_FOLLOWS_IDS)
      : MAX_FOLLOWS_OF_FOLLOWS_IDS;

    const ids = await userService.getFollowsOfFollowsIds(viewerId, { limit: parsedLimit });

    logger.debug('GET /users/follows-of-follows-ids', {
      viewerId,
      limit: parsedLimit,
      count: ids.length,
    });

    sendSuccess(res, ids);
  }),
);

/**
 * GET /users/me/graph
 *
 * The authenticated VIEWER's OWN social graph — the accounts they follow, the
 * subset who follow back (mutuals), and the accounts they have blocked — as ONE
 * ids-only payload `{ followingIds, mutualIds, blockedIds, restrictedIds }`. Consolidates the
 * three per-viewer graph reads consuming apps (Mention, Allo, Homiio) otherwise
 * make as separate round trips on nearly every feed request.
 *
 * The viewer is derived SERVER-SIDE from the authenticated user session via
 * `resolveViewerId` — never a client-supplied id, and there is no `:userId`
 * param to spoof (anti-IDOR). Service-token delegation is intentionally not
 * accepted because blocks and restrictions are private relationship data.
 * OPTIONAL semantics: an anonymous or service-token caller has no graph →
 * every list is empty.
 *
 * Backed by a short-TTL Redis cache (`graphCache`) filled on miss and busted by
 * the follow/unfollow/block/unblock write paths; degrades to a straight Postgres
 * recompute when Redis is unconfigured.
 *
 * Registered as a two-segment `/me/graph` path (distinct from the single-segment
 * `/:userId` param route) so Express never treats it as a `:userId` value.
 *
 * @returns {ViewerGraph} `{ followingIds, mutualIds, blockedIds, restrictedIds }`.
 */
router.get(
  '/me/graph',
  optionalUserOrServiceAuth,
  asyncHandler(async (req: OptionalUserOrServiceRequest, res: Response) => {
    // Personal sessions and verified own requester context select their exact
    // account. An external service header never selects a private graph.
    const viewerId =
      req.serviceApp && req.serviceApp.authority !== 'first_party'
        ? undefined
        : resolveViewerId(req);

    // Anonymous / no-user-context callers have no graph. Short-circuit with the
    // empty graph and never touch the cache (its keys are strictly per-viewer).
    if (!viewerId) {
      sendSuccess(res, { followingIds: [], mutualIds: [], blockedIds: [], restrictedIds: [] });
      return;
    }

    const cached = await graphCache.get(viewerId);
    if (cached) {
      sendSuccess(res, cached);
      return;
    }

    const graph = await userService.getViewerGraph(viewerId);
    await graphCache.set(viewerId, graph);

    logger.debug('GET /users/me/graph', {
      viewerId,
      following: graph.followingIds.length,
      mutuals: graph.mutualIds.length,
      blocked: graph.blockedIds.length,
    });

    sendSuccess(res, graph);
  }),
);

/**
 * GET /users/:userId
 *
 * Get user profile by ID
 *
 * @param {string} userId - User ID
 * @returns {User} User profile with statistics
 */
router.get(
  '/:userId',
  optionalUserOrServiceAuth,
  resolveUserId,
  asyncHandler(async (req: OptionalUserOrServiceRequest, res: Response) => {
    const { userId } = req.params;

    const user = await userService.getPublicUserById(userId);

    if (!user || user.accountStatus === 'archived' || user.ethosTier === 'restricted') {
      throw new NotFoundError('User not found');
    }

    // Viewer-relative relationship: computed in the SAME handler (no second
    // round-trip) from the Follow model when the request is authenticated.
    // `userId` is already resolved to the canonical ObjectId by `resolveUserId`.
    // OMITTED for anonymous requests and for a self-view.
    const viewerId = resolveViewerId(req);
    // The statistics, the relationship and the external identities are three
    // independent reads of a profile already found: issued together, they cost
    // the database round trips of the longest one, not of all three in a row.
    // The identities key on the DTO id, which is the found row's id, exactly as
    // `withExternalIdentities` reads it off the formatted response.
    const [stats, relationship, identities, overlays] = await Promise.all([
      userService.getUserStats(userId),
      viewerId && viewerId !== userId
        ? userService.getViewerRelationship(viewerId, userId)
        : undefined,
      userService.externalIdentitiesOf(userService.formatUserResponse(user).id ?? ''),
      // The caller's override of this account, read beside the rest (no serial round trip added).
      callerAppProfileOverlays(req, res, [userService.formatUserResponse(user).id ?? '']),
    ]);

    // Format response with stats
    const response = userService.formatUserResponse(user, stats);
    if (relationship) response.relationship = relationship;

    logger.debug('GET /users/:userId', { userId });
    sendSuccess(res, await withColorPalettes({ ...shownWith(response, overlays), ...identities }));
  }),
);

/**
 * GET /users/:userId/followers
 *
 * Get user's followers with pagination
 *
 * @param {string} userId - User ID
 * @query {number} limit - Number of results (max 100, default 50)
 * @query {number} offset - Pagination offset (default 0)
 * @query {string} sort - `stable` (default); deprecated `recent`/`oldest` aliases have the same order
 * @returns {PaginatedResponse<PublicUserProfile>} Paginated list of followers
 */
router.get(
  '/:userId/followers',
  optionalUserOrServiceAuth,
  resolveUserId,
  validatePagination,
  validateFollowGraphSort,
  asyncHandler(async (req: OptionalUserOrServiceRequest, res: Response) => {
    const { userId } = req.params;
    const { limit, offset } = req.query as FollowGraphQuery;
    const sort = readFollowGraphSort(req);

    const parsedLimit = limit
      ? Math.min(Number.parseInt(limit, 10), PAGINATION.MAX_LIMIT)
      : PAGINATION.DEFAULT_LIMIT;
    const parsedOffset = offset ? Number.parseInt(offset, 10) : 0;

    await assertDiscoverableTargetUser(userId);

    const result = await userService.getUserFollowers(userId, {
      limit: parsedLimit,
      offset: parsedOffset,
      sort,
    });

    logger.debug('GET /users/:userId/followers', {
      userId,
      limit: parsedLimit,
      offset: parsedOffset,
      sort,
      total: result.total,
    });

    sendPaginated(
      res,
      await showAsCallerApplication(req, res, result.data),
      result.total,
      result.limit,
      result.offset,
    );
  }),
);

/**
 * GET /users/:userId/moderators
 *
 * A community's moderators (its active members), public like the community.
 * 404 for any account that is not a community — see
 * `UserService.getCommunityModerators`.
 *
 * @returns {{ data: PublicUserProfile[] }}
 */
router.get(
  '/:userId/moderators',
  optionalUserOrServiceAuth,
  resolveUserId,
  asyncHandler(async (req: OptionalUserOrServiceRequest, res: Response) => {
    const { userId } = req.params;
    await assertDiscoverableTargetUser(userId);
    const moderators = await userService.getCommunityModerators(userId);
    res.json({ data: await showAsCallerApplication(req, res, moderators) });
  }),
);

/**
 * GET /users/:userId/following
 *
 * Get users that this user is following with pagination
 *
 * @param {string} userId - User ID
 * @query {number} limit - Number of results (max 100, default 50)
 * @query {number} offset - Pagination offset (default 0)
 * @query {string} sort - `stable` (default); deprecated `recent`/`oldest` aliases have the same order
 * @returns {PaginatedResponse<PublicUserProfile>} Paginated list of following
 */
router.get(
  '/:userId/following',
  optionalUserOrServiceAuth,
  resolveUserId,
  validatePagination,
  validateFollowGraphSort,
  asyncHandler(async (req: OptionalUserOrServiceRequest, res: Response) => {
    const { userId } = req.params;
    const { limit, offset } = req.query as FollowGraphQuery;
    const sort = readFollowGraphSort(req);

    const parsedLimit = limit
      ? Math.min(Number.parseInt(limit, 10), PAGINATION.MAX_LIMIT)
      : PAGINATION.DEFAULT_LIMIT;
    const parsedOffset = offset ? Number.parseInt(offset, 10) : 0;

    await assertDiscoverableTargetUser(userId);

    const result = await userService.getUserFollowing(userId, {
      limit: parsedLimit,
      offset: parsedOffset,
      sort,
    });

    logger.debug('GET /users/:userId/following', {
      userId,
      limit: parsedLimit,
      offset: parsedOffset,
      sort,
      total: result.total,
    });

    sendPaginated(
      res,
      await showAsCallerApplication(req, res, result.data),
      result.total,
      result.limit,
      result.offset,
    );
  }),
);

/**
 * GET /users/:userId/mutuals
 *
 * "Followers you know" — the MUTUAL followers between the authenticated viewer
 * and the target user: users U such that the VIEWER follows U AND U follows
 * :userId.
 *
 * The viewer is derived SERVER-SIDE from the auth token (never a client-supplied
 * param) via `resolveViewerId`, the same dual-auth viewer resolution the
 * recommendation surfaces use. OPTIONAL semantics — the request is never
 * rejected: an anonymous caller (or a service token with no user context) has no
 * "you follow" set, so the response is an empty page; a self-target
 * (`:userId === viewer`) is likewise empty. The empty/self guards live in the
 * service so the route stays thin.
 *
 * @param {string} userId - Target user ID (ObjectId or publicKey; resolved first)
 * @query {number} limit - Number of results (max 100, default 50)
 * @query {number} offset - Pagination offset (default 0)
 * @query {string} sort - `stable` (default); deprecated `recent`/`oldest` aliases have the same order
 * @returns {PaginatedResponse<PublicUserProfile>} Paginated list of mutual followers
 */
router.get(
  '/:userId/mutuals',
  optionalUserOrServiceAuth,
  resolveUserId,
  validatePagination,
  validateFollowGraphSort,
  asyncHandler(async (req: OptionalUserOrServiceRequest, res: Response) => {
    const { userId } = req.params;
    const { limit, offset } = req.query as FollowGraphQuery;
    const sort = readFollowGraphSort(req);

    // Viewer is always the authenticated principal — never a client param.
    const viewerId = resolveViewerId(req);

    const parsedLimit = limit
      ? Math.min(Number.parseInt(limit, 10), PAGINATION.MAX_LIMIT)
      : PAGINATION.DEFAULT_LIMIT;
    const parsedOffset = offset ? Number.parseInt(offset, 10) : 0;

    await assertDiscoverableTargetUser(userId);

    const result = await userService.getUserMutuals(viewerId, userId, {
      limit: parsedLimit,
      offset: parsedOffset,
      sort,
    });

    logger.debug('GET /users/:userId/mutuals', {
      viewerId,
      userId,
      limit: parsedLimit,
      offset: parsedOffset,
      sort,
      total: result.total,
    });

    sendPaginated(
      res,
      await showAsCallerApplication(req, res, result.data),
      result.total,
      result.limit,
      result.offset,
    );
  }),
);

/**
 * GET /users/:userId/follow-status
 *
 * Check if current user is following target user
 *
 * @param {string} userId - Target user ID
 * @returns {boolean} Following status
 */
router.get(
  '/:userId/follow-status',
  authMiddleware,
  resolveUserId,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { userId: targetUserId } = req.params;
    const currentUserId = req.user?.id;

    if (!currentUserId) {
      throw new UnauthorizedError('Authentication required');
    }

    const isFollowing = await userService.isFollowing(currentUserId, targetUserId);

    logger.debug('GET /users/:userId/follow-status', {
      currentUserId,
      targetUserId,
      isFollowing,
    });

    sendSuccess(res, { isFollowing });
  }),
);

/**
 * POST /users/:userId/follow
 *
 * Toggle follow relationship (follow if not following, unfollow if following)
 *
 * @param {string} userId - Target user ID to follow/unfollow
 * @returns {object} Action result with updated counts
 */
router.post(
  '/:userId/follow',
  authMiddleware,
  resolveUserId,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { userId: targetUserId } = req.params;
    const currentUserId = req.user?.id;

    if (!currentUserId) {
      throw new UnauthorizedError('Authentication required');
    }

    try {
      const result = await userService.toggleFollow(currentUserId, targetUserId);

      logger.info('User follow toggled', {
        currentUserId,
        targetUserId,
        action: result.action,
      });

      sendSuccess(res, {
        message: `Successfully ${result.action === 'follow' ? 'followed' : 'unfollowed'} user`,
        action: result.action,
        counts: result.counts,
      });
    } catch (error) {
      if (error instanceof Error) {
        if (error.message === 'Cannot follow yourself') {
          throw new BadRequestError('Cannot follow yourself');
        }
        if (error.message === 'User not found') {
          throw new NotFoundError('User not found');
        }
      }
      throw error;
    }
  }),
);

/**
 * DELETE /users/:userId/follow
 *
 * Unfollow a user
 *
 * @param {string} userId - Target user ID to unfollow
 * @returns {object} Action result with updated counts
 */
router.delete(
  '/:userId/follow',
  authMiddleware,
  resolveUserId,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { userId: targetUserId } = req.params;
    const currentUserId = req.user?.id;

    if (!currentUserId) {
      throw new UnauthorizedError('Authentication required');
    }

    // Check if currently following
    const isFollowing = await userService.isFollowing(currentUserId, targetUserId);

    if (!isFollowing) {
      throw new BadRequestError('Not following this user');
    }

    // Toggle will unfollow since we know they're following
    const result = await userService.toggleFollow(currentUserId, targetUserId);

    logger.info('User unfollowed', {
      currentUserId,
      targetUserId,
    });

    sendSuccess(res, {
      message: 'Successfully unfollowed user',
      action: result.action,
      counts: result.counts,
    });
  }),
);

/**
 * PUT /users/:userId/privacy
 *
 * Update user privacy settings (requires ownership)
 *
 * @param {string} userId - User ID
 * @body {object} privacySettings - Privacy settings object
 * @returns {User} Updated user object
 */
router.put(
  '/:userId/privacy',
  authMiddleware,
  resolveUserId,
  requireOwnership,
  validate({ body: updatePrivacyBodySchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { userId } = req.params;

    if (!req.body?.privacySettings || typeof req.body.privacySettings !== 'object') {
      throw new BadRequestError('Invalid privacy settings');
    }

    // Merge only the provided fields. Replacing the whole settings object would
    // wipe every toggle the client did not include; the service owns that merge and the
    // userCache invalidation that keeps the next session read fresh.
    const incoming = req.body.privacySettings as Record<string, unknown>;
    const updatedSettings = await userService.updatePrivacySettings(userId, incoming);
    if (!updatedSettings) {
      throw new NotFoundError('User not found');
    }

    const updatedUser = await userService.getUserById(userId);
    if (!updatedUser) {
      throw new NotFoundError('User not found');
    }

    logger.info('User privacy settings updated', { userId });

    sendSuccess(
      res,
      userService.formatUserResponse(updatedUser, undefined, { includePrivateFields: true }),
    );
  }),
);

/**
 * POST /users/search
 *
 * Search for users by username or name
 *
 * @body {string} query - Search query
 * @returns {User[]} Array of matching users
 */
router.post(
  '/search',
  optionalUserOrServiceAuth,
  validate({ body: searchUsersBodySchema }),
  asyncHandler(async (req, res) => {
    await usersController.searchUsers(req, res, () => {});
  }),
);

/**
 * Retired: asking for the verified badge.
 *
 * Verification comes from an account's ethos; it cannot be requested or
 * bought. The route only ever logged the request, so nothing is lost. It
 * answers 410 Gone, so a pre-7.78.0 `@oxy.so/core` (`users.requestVerification`)
 * or a pre-15.4.0 `@oxy.so/services` (the account verification screen) learns
 * why. The answer is static and reads nothing, so it needs no authentication.
 */
router.post('/verify/request', () => {
  throw new ApiError(
    410,
    'Verification cannot be requested. Oxy verifies accounts from their ethos.',
    'VERIFICATION_REQUEST_RETIRED',
  );
});

/**
 * Per-user rate limiter for the signed identity export (5/hour). The export
 * assembles the full account snapshot and signs it — it is intentionally
 * expensive, so it is throttled per authenticated user.
 */
const identityExportLimiter = rateLimit({
  prefix: 'rl:identity:export:',
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: 'Too many export requests. Please try again later.',
  keyGenerator: (req) => {
    const userId = (req as AuthRequest).user?.id;
    return userId ? `identity:export:${userId}` : `identity:export:ip:${hashedIpKey(req)}`;
  },
});

/**
 * GET /users/me/export
 *
 * Signed, open-format self-sovereign data export ("credible exit"). Returns the
 * `ExportBundle` (DID document, profile, verified domains, auth methods, signed
 * records, app data, social graph, and the account's own financial history)
 * sealed with an Oxy provenance attestation. `?format=ndjson` streams each
 * section as newline-delimited JSON for large accounts.
 */
router.get(
  '/me/export',
  authMiddleware,
  identityExportLimiter,
  validate({ query: identityExportQuerySchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      throw new UnauthorizedError('Authentication required');
    }

    const result = await buildExportBundle(userId);
    if (!result) {
      throw new NotFoundError('User not found');
    }

    const { bundle, attestationMissing } = result;
    const format = (req.query.format as string) || 'json';
    const stamp = Date.now();

    if (format === 'ndjson') {
      res.setHeader('Content-Type', 'application/x-ndjson');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="oxy-identity-export-${stamp}.ndjson"`,
      );
      const writeLine = (obj: unknown) => res.write(`${JSON.stringify(obj)}\n`);
      writeLine({
        kind: 'meta',
        $schema: bundle['$schema'],
        exportedAt: bundle.exportedAt,
        did: bundle.did,
        didDocument: bundle.didDocument,
        profile: bundle.profile,
        verifiedDomains: bundle.verifiedDomains,
        authMethods: bundle.authMethods,
      });
      for (const record of bundle.signedRecords) writeLine({ kind: 'signedRecord', record });
      for (const item of bundle.appData) writeLine({ kind: 'appData', item });
      for (const did of bundle.social.following) writeLine({ kind: 'following', did });
      for (const did of bundle.social.followers) writeLine({ kind: 'follower', did });
      // One line per financial row rather than one line carrying the whole
      // section: the ndjson arm exists for the accounts where a section is too
      // large to hold, and this is the section that grows without bound.
      for (const receipt of bundle.financial.receipts) writeLine({ kind: 'financial', receipt });
      for (const entry of bundle.financial.ledgerEntries) {
        writeLine({ kind: 'financial', ledgerEntry: entry });
      }
      for (const reservation of bundle.financial.reservations) {
        writeLine({ kind: 'financial', reservation });
      }
      writeLine({ kind: 'attestation', attestation: bundle.attestation });
      res.end();
      logger.info('Signed identity export streamed', { userId, format, attestationMissing });
      return;
    }

    // Validate the producer output against the published contract. Both the
    // signed bundle and the no-key bundle (`attestation: null`, now that the
    // contract's attestation is nullable) MUST conform.
    exportBundleSchema.parse(bundle);

    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="oxy-identity-export-${stamp}.json"`,
    );
    res.json(bundle);
    logger.info('Signed identity export generated', { userId, format, attestationMissing });
  }),
);

/**
 * @openapi
 * /users/me/deletion-check:
 *   get:
 *     tags:
 *       - Users
 *     summary: Organizations the current person alone owns, before deleting the account
 *     description: >
 *       Read-only. Lists every non-personal account (organization, project, bot)
 *       of which the authenticated person is the ONLY active owner, with the
 *       active members who could take it over (admins first, then the longest
 *       standing, at most 20). An account with another active owner is not
 *       listed: there is nothing to decide. Each entry carries only what a
 *       co-member already sees (id, public display name, role), never a legal
 *       name or an email. Deleting the account is never blocked by these:
 *       `DELETE /users/me` accepts an optional `organizations` object that
 *       decides each one (`{ action: 'transfer', toUserId }` or
 *       `{ action: 'delete' }`), and an organization not named there passes to
 *       its best active member, or is closed when nobody else belongs to it.
 *       A third-party application's token is refused. Never cached.
 *     responses:
 *       200:
 *         description: The accounts the person alone owns.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     ownedOrganizations:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           accountId:
 *                             type: string
 *                           kind:
 *                             type: string
 *                             example: organization
 *                           displayName:
 *                             type: [string, "null"]
 *                           otherOwners:
 *                             type: integer
 *                             example: 0
 *                           otherMembers:
 *                             type: integer
 *                           transferCandidates:
 *                             type: array
 *                             items:
 *                               type: object
 *                               properties:
 *                                 userId:
 *                                   type: string
 *                                 displayName:
 *                                   type: [string, "null"]
 *                                 role:
 *                                   type: string
 *                                   example: admin
 *       401:
 *         description: Not authenticated.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get(
  '/me/deletion-check',
  authMiddleware,
  // A third-party application's token never reads this.
  requireFirstPartyDeviceAccess,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      throw new UnauthorizedError('Authentication required');
    }
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, await checkDeletionOrganizations(userId));
  }),
);

/**
 * @openapi
 * /users/me:
 *   delete:
 *     tags:
 *       - Users
 *     summary: Permanently delete the current account
 *     description: >
 *       Hard-delete the authenticated user's account. The person proves it
 *       is them at the time of deletion with the account's own factor: an
 *       account with a Commons key signs `delete:{publicKey}:{timestamp}`
 *       with it (see `KeyManager.sign` in `@oxy.so/core`), rejected if older
 *       than 5 minutes (plus `totpCode` if it has an authenticator); an
 *       account without a key sends `reauth` — the code
 *       `POST /users/me/reauth/email` (action `delete_account`) just sent to
 *       its email, plus its authenticator code when it has one. A
 *       third-party application's token is refused. Either way the confirmation text must match the account's
 *       username.
 *
 *       Successful deletion removes all mailboxes, messages, and S3
 *       attachments owned by the user, and records an `account.deleted`
 *       event that tells every relying application to erase what it holds
 *       for this account (pushed as a signed webhook and served from
 *       `/internal/account-events`; see docs/identity/account-events.md).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - confirmText
 *             properties:
 *               reauth:
 *                 type: object
 *                 description: "An account without a key: the email code `POST /users/me/reauth/email` sent (emailCode.verificationId, emailCode.code), plus totpCode when the account has an authenticator."
 *               totpCode:
 *                 type: string
 *                 description: An account with a key and an authenticator — its code or a backup code.
 *               signature:
 *                 type: string
 *                 description: Hex-encoded secp256k1 signature over `delete:{publicKey}:{timestamp}`.
 *                 example: 3045022100abcd...3045022100efgh
 *               timestamp:
 *                 type: integer
 *                 description: Unix milliseconds when the signature was produced.
 *                 example: 1714576800000
 *               confirmText:
 *                 type: string
 *                 description: Must equal the account's username.
 *                 example: alice
 *               organizations:
 *                 type: object
 *                 description: >
 *                   Optional decision per account the person is the ONLY owner of
 *                   (see `GET /users/me/deletion-check`), keyed by the account id:
 *                   `{ "action": "transfer", "toUserId": "..." }` hands it to an
 *                   active member, `{ "action": "delete" }` closes it with the
 *                   person. One not named passes to its best active member (an
 *                   admin first, else the longest standing) or, with nobody else,
 *                   is closed. They are settled in the same transaction as the
 *                   deletion; deleting is never refused because of one.
 *                 additionalProperties:
 *                   type: object
 *                   required:
 *                     - action
 *                   properties:
 *                     action:
 *                       type: string
 *                       enum: [transfer, delete]
 *                     toUserId:
 *                       type: string
 *                       description: Required for `transfer`.
 *     responses:
 *       200:
 *         description: Account deleted.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Account deleted successfully
 *       400:
 *         description: >
 *           Missing field, expired signature, mismatched confirmText, or an
 *           organization decision that cannot be carried out
 *           (`ORGANIZATION_NOT_SOLELY_OWNED`, `ORGANIZATION_TRANSFER_TARGET_INVALID`);
 *           nothing is deleted and the request can be retried.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Invalid signature.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: User not found.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.delete(
  '/me',
  authMiddleware,
  // A third-party application's token never deletes the account.
  requireFirstPartyDeviceAccess,
  validate({ body: deleteAccountSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      throw new UnauthorizedError('Authentication required');
    }

    const { signature, timestamp, reauth, totpCode, confirmText, organizations } =
      req.body as DeleteAccountBody;

    const [user] = await getDb()
      .select({ publicKey: users.publicKey, username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Before any factor is spent: a mistyped confirmation costs nothing.
    if (confirmText !== user.username) {
      throw new BadRequestError('Confirmation text does not match username');
    }
    // Also before any factor is spent: a decision about an organization that
    // cannot be carried out is a 400 the person fixes and retries, with nothing
    // destroyed and no one-time code used up.
    await assertOrganizationChoicesValid(userId, organizations);

    if (user.publicKey) {
      // A Commons account: the deletion is signed with its key.
      if (!signature || !timestamp) {
        throw new BadRequestError('Signature and timestamp are required to delete account');
      }
      const message = `delete:${user.publicKey}:${timestamp}`;
      const isValidSignature = SignatureService.verifySignature(message, signature, user.publicKey);

      // Check timestamp is recent (within 5 minutes), allowing modest client clock skew
      if (!SignatureService.isTimestampFresh(timestamp)) {
        throw new BadRequestError('Signature has expired. Please try again.');
      }

      if (!isValidSignature) {
        throw new UnauthorizedError('Invalid signature');
      }
      // …and, if it ever has an authenticator, its code too.
      if (await isTotpEnabled(userId)) {
        if (!totpCode) {
          throw new ApiError(
            401,
            'Enter the code from your authenticator app too.',
            SIGN_IN_ERROR_CODES.totpRequired,
          );
        }
        if (!(await verifySecondFactor(userId, totpCode))) {
          throw new ApiError(
            401,
            'That authenticator code is not right.',
            SIGN_IN_ERROR_CODES.secondFactorInvalid,
          );
        }
      }
    } else {
      // An account without a key: a code just sent to its email for THIS
      // deletion (its password when it has no email), plus its authenticator
      // code when it has one (`reauth.service.ts`).
      if (!reauth) {
        throw new BadRequestError('Confirm the deletion first');
      }
      await verifyAccountReauth(userId, reauth, 'delete_account');
    }

    // Holds are checked before anything is destroyed; a live subscription,
    // an in-flight reservation or a live BYOK connection answers 409.
    const outcome = await deleteAccount(userId, user.username ?? null, { organizations });
    if (outcome.retained) {
      sendSuccess(res, {
        message:
          'Account closed. Records that must be retained are kept — financial history as required ' +
          'by law, and the lifecycle audit of any credential that existed; all optional data has ' +
          'been deleted.',
        retained: true,
        retainedRecords: outcome.retainedRecords,
        organizations: outcome.organizations,
      });
      return;
    }
    sendSuccess(res, {
      message: 'Account deleted successfully',
      retained: false,
      organizations: outcome.organizations,
    });
  }),
);

/**
 * PUT /users/resolve — compatibility for service connectors and automation.
 * Federated actors are fetched and adjudicated by the same Oxy-owned identity
 * resolver as public profiles. Only actorUri, a transport hint, and avatar
 * refresh flags are consumed from a federated caller. Agent/automated profiles
 * retain their existing scope, owner, username collision, and type guards.
 */
interface ResolveUserBody {
  type?: unknown;
  username?: unknown;
  actorUri?: unknown;
  domain?: unknown;
  displayName?: unknown;
  avatar?: unknown;
  bio?: unknown;
  ownerId?: unknown;
  refresh?: unknown;
  forceAvatarRefresh?: unknown;
}

/**
 * Dedicated per-app limiter for PUT /users/resolve — the federated/agent user
 * find-or-create that a relying app's connectors call in BULK during a backfill
 * (one resolve per unique external author), all through a single NAT egress IP.
 *
 * This path is EXEMPT from the global browser per-IP limiter (rl:general) and the
 * slowDown penalty (see `isFirstPartyServiceRequest` in middleware/security),
 * because that per-IP browser budget — shared across ALL of the app's oxy-api
 * calls from one NAT IP — 429'd bulk resolves (the same failure mode as the
 * federation sign surface). This is therefore its dedicated budget. Keyed by the
 * calling service app id (never the shared NAT IP), sized like
 * `federationServiceLimiter` (60000/15min ≈ 66 req/s): generous enough for a
 * large author backfill, still bounding a runaway or compromised credential.
 * Applied AFTER serviceAuthMiddleware so `req.serviceApp` is populated for the key.
 */
const userResolveServiceLimiter = rateLimit({
  prefix: 'rl:user-resolve:service:',
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'development' ? 120000 : 60000,
  message: 'Too many federated-user resolve requests, please slow down.',
  keyGenerator: (req: Request) => {
    const appId = (req as ServiceAuthRequest).serviceApp?.appId;
    return appId ? `app:${appId}` : hashedIpKey(req);
  },
});

router.put(
  '/resolve',
  serviceAuthMiddleware,
  userResolveServiceLimiter,
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    // Scope gate — only service tokens explicitly granted `federation:write`
    // may create or update federated/agent/automated users.
    if (!hasServiceAuthority(req.serviceApp, 'federation:write')) {
      throw new ForbiddenError('Missing required scope: federation:write');
    }

    const body = req.body as ResolveUserBody;
    const { type, username, actorUri, displayName, avatar, bio, ownerId } = body;
    // Either flag (truthy) forces an http avatar to be re-downloaded, replacing
    // any existing stored file id. Mention passes `refresh: true` on its
    // scheduled federated-actor refresh.
    const forceAvatarRefresh = body.refresh === true || body.forceAvatarRefresh === true;

    const RESOLVE_USER_TYPES = ['federated', 'agent', 'automated'] as const;
    type ResolveUserType = (typeof RESOLVE_USER_TYPES)[number];
    const isResolveUserType = (value: unknown): value is ResolveUserType =>
      typeof value === 'string' && (RESOLVE_USER_TYPES as readonly string[]).includes(value);
    if (!isResolveUserType(type)) {
      throw new BadRequestError('type must be "federated", "agent", or "automated"');
    }
    if (type === 'federated') {
      if (typeof actorUri !== 'string' || !actorUri)
        throw new BadRequestError('actorUri is required');
      const result = await federationService.resolveExternalActorIdentity(
        actorUri,
        typeof username === 'string' ? username : undefined,
        { forceAvatarRefresh },
      );
      if (!result) throw new BadRequestError('External actor could not be verified');
      return sendSuccess(res, result.user);
    }
    if (!username || typeof username !== 'string') {
      throw new BadRequestError('username is required');
    }
    if (ownerId !== undefined && ownerId !== null) {
      if (typeof ownerId !== 'string' || !isAccountIdFormat(ownerId)) {
        throw new BadRequestError('ownerId must be a valid user id');
      }
    }

    // The column payload — never an auth field.
    const fields: AutomatedAccountFields = {};
    if (typeof ownerId === 'string') {
      fields.automationOwnerId = ownerId;
    }

    // Clean free-text fields sourced from untrusted remote actors
    // (agent/automated) before persisting. The bio renders as TEXT in client
    // apps, so we decode entities + strip tags (sanitizePlainText) rather than
    // HTML-entity-escape it — escaping would store a literal `&#x27;`/`&amp;`
    // that the client then double-renders. XSS protection comes from tag-
    // stripping here plus the client's text-rendering auto-escape, not entity
    // escaping. (See utils/sanitize.ts sanitizePlainText.)
    if (typeof displayName === 'string') {
      // Cleaned by the row's kind in `upsertAutomatedAccount`; the cleaned name
      // can never contain an XSS vector.
      fields.displayName = displayName;
    }
    if (typeof bio === 'string') {
      fields.bio = sanitizePlainText(bio);
    }

    // Avatar handling splits two ways:
    //  - A raw http(s) URL is downloaded into an Oxy file OFF the request path
    //    (fire-and-forget after the upsert) so we never block the response on
    //    remote I/O. The avatar field may therefore lag one refresh cycle: the
    //    response carries the previous (or absent) avatar and the new file id
    //    lands shortly after. The scheduler throttles forced re-downloads and
    //    sends conditional (ETag / Last-Modified) requests.
    //  - A non-URL value is already a stored file id; set it synchronously.
    const remoteAvatarUrl =
      typeof avatar === 'string' && avatar.startsWith('http') ? avatar : undefined;
    if (typeof avatar === 'string' && !remoteAvatarUrl) {
      fields.avatar = avatar;
    }

    // One read of the handle's holder decides insert, update or 409 — see
    // `upsertAutomatedAccount`.
    const resolved = await upsertAutomatedAccount(type, username, fields);
    const resolvedUserId = resolved.id;

    const user = await userService.readAccountDocument(resolvedUserId);
    if (!user) {
      throw new Error('Failed to resolve user');
    }

    // This route mutates user state (avatar/name/bio/federation fields), so the
    // in-memory user cache must be invalidated — otherwise getUserBySession can
    // serve a stale record and silently revert this update.
    userCache.invalidate(resolvedUserId);

    // Kick the remote avatar download off the request path. The scheduler
    // resolves the user fresh, honours the throttle + conditional requests, and
    // invalidates the cache again once the new file id is persisted. Never
    // awaited — must not delay the response.
    // Read as a FILE ID, through the one helper that owns that question: the third
    // argument below is the file the download DELETES when it replaces it, and
    // a legacy `users.avatar` can still hold a remote URL, which is not a file.
    const existingStoredFileId = storedAvatarFileId(resolved.previousAvatar ?? undefined);
    if (remoteAvatarUrl && (forceAvatarRefresh || existingStoredFileId === undefined)) {
      federationService.scheduleAvatarRefresh(
        resolvedUserId,
        remoteAvatarUrl,
        existingStoredFileId,
        { force: forceAvatarRefresh },
      );
    }

    logger.info('External user resolved', { type, username, userId: resolvedUserId });

    sendSuccess(res, user);
  }),
);

export default router;
