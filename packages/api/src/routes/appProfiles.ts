/**
 * Per-application profiles (OxyHQ/oxy#2602, the Accounts Center model).
 *
 * TWO routers, because two audiences must never share a route:
 *
 * - {@link ownerAppProfilesRouter}, mounted at `/users/me/app-profiles` BEFORE the
 *   generic `/users` router: the account holder (a user bearer) lists every
 *   application that has a profile surface, edits one application's override and
 *   resets it. It is the only place that shows more than one application's row.
 * - {@link appAppProfilesRouter}, mounted at `/app-profiles`: ONE application reads
 *   and edits ITS OWN override for a person. The application is always the verified
 *   credential's (`req.serviceApp.appId` or the bearer's `req.oxyToken.applicationId`),
 *   never a path, query, body or header value, so one application cannot name
 *   another's row.
 *
 * ## Lanes of the application router
 *
 * - `GET /self/users/:userId`, a SERVICE token (`serviceAuthMiddleware`): an own
 *   (first-party) workload is allowed; an external credential needs `profile:read`.
 *   A USER bearer bound to an application: the person's own, and a third party's token
 *   needs `profile:read` (`applicationTokenRoutes.ts`).
 * - `PATCH /self/users/:userId`, (A) an own workload acting for the person
 *   (`X-Oxy-User-Id`, declared as `oxy:app-profiles` in the registry,
 *   `firstPartyRequesterFor`), whose subject must be `:userId`; or (B) a user bearer
 *   whose session is bound to the application and whose account is `:userId`. A
 *   trusted application's session holds no scopes and writes every field its surface
 *   supports; a third party's token needs `profile:<field>:write` for each field named.
 *   An external service credential cannot write: only the person (B) or Oxy's own
 *   delegation (A) can.
 *
 * A user session with no application (the shared device session) is refused on the
 * application router: it is not an application. "No surface", "unknown account" and
 * "not your account" are one and the same `404 APP_PROFILE_NOT_FOUND`.
 *
 * Every response, errors included, is `Cache-Control: no-store`: these answers differ
 * per person and per application.
 */

import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import {
  appProfilePatchSchema,
  ownerAppProfileListSchema,
  ownerAppProfileSchema,
  resolvedAppProfileSchema,
  type AppProfilePatch,
} from '@oxy.so/contracts';
import { authMiddleware, type AuthRequest, type ServiceAuthRequest } from '../middleware/auth';
import { firstPartyRequesterFor } from '../middleware/firstPartyRequester';
import { rateLimit } from '../middleware/rateLimiter';
import { userOrServiceAuthMiddleware } from '../middleware/userOrServiceAuth';
import { validate } from '../middleware/validate';
import {
  appPatch,
  appProfileNotFound,
  listOwnerProfiles,
  ownerPatch,
  ownerReset,
  readAppProfile,
} from '../services/appProfiles.service';
import { PROFILE_READ_SCOPE } from '../utils/applicationScopes';
import { asyncHandler } from '../utils/asyncHandler';
import { BadRequestError, ForbiddenError, UnauthorizedError } from '../utils/error';
import { hashedIpKey } from '../utils/ipKey';
import { hasServiceAuthority } from '../utils/serviceAuthority';
import { serviceRateLimitKey } from '../utils/serviceRateLimitKey';

/** A request either lane may carry: a user session (`user`, `oxyToken`) or a service principal. */
type ProfileRequest = AuthRequest & ServiceAuthRequest;

const appIdParams = z.strictObject({ appId: z.string().min(1).max(128) });
const appUserParams = z.strictObject({ userId: z.string().min(1).max(128) });

/** Every response of these routes is personal and per application: never stored. */
function noStore(_req: unknown, res: Response, next: NextFunction): void {
  res.set('Cache-Control', 'no-store');
  next();
}

/** The version an `If-Match` header names: a bare or quoted integer; `0` is "no row yet". */
function parseIfMatch(header: string | undefined): number | undefined {
  if (header === undefined) return undefined;
  const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
  if (!match) {
    throw new BadRequestError('If-Match must be the profile version you read (an integer)', {
      header: 'If-Match',
    });
  }
  return Number(match[1]);
}

function userKey(req: ProfileRequest): string {
  return req.user?.id ? `usr:${req.user.id}` : hashedIpKey(req);
}

const ownerReadLimiter = rateLimit({
  prefix: 'rl:app-profiles:owner:read:',
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: (req) => userKey(req as ProfileRequest),
});
const ownerWriteLimiter = rateLimit({
  prefix: 'rl:app-profiles:owner:write:',
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: (req) => userKey(req as ProfileRequest),
});
const appReadLimiter = rateLimit({
  prefix: 'rl:app-profiles:app:read:',
  windowMs: 60 * 1000,
  max: 600,
  keyGenerator: (req) => {
    const request = req as ProfileRequest;
    return request.serviceApp ? serviceRateLimitKey(request.serviceApp) : userKey(request);
  },
});
const appWriteLimiter = rateLimit({
  prefix: 'rl:app-profiles:app:write:',
  windowMs: 60 * 1000,
  max: 300,
  keyGenerator: (req) => {
    const request = req as ProfileRequest;
    return request.serviceApp ? serviceRateLimitKey(request.serviceApp) : userKey(request);
  },
});

function requireAccountId(req: ProfileRequest): string {
  const accountId = req.user?.id;
  if (!accountId) throw new UnauthorizedError('Authentication required');
  return accountId;
}

// ---------------------------------------------------------------------------
// Owner: /users/me/app-profiles
// ---------------------------------------------------------------------------

export const ownerAppProfilesRouter = Router();
ownerAppProfilesRouter.use(noStore);

/**
 * @openapi
 * /users/me/app-profiles:
 *   get:
 *     tags: [Users]
 *     summary: The profile the account has in each application that has one
 *     description: >-
 *       Every application whose registry surface supports at least one profile field
 *       (display name, avatar, bio, links), with what the account holds there: the Oxy
 *       default it falls back to, the stored override and its source per field, what the
 *       application actually shows, and the `version` to send back as `If-Match`. Only the
 *       account holder can read this list: no other caller can learn which applications an
 *       account uses. The legal name is never listed. Not stored by any cache.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: The account's application profiles.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [profiles]
 *               properties:
 *                 profiles:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/OwnerAppProfile'
 *       401:
 *         description: Missing or invalid bearer token.
 *       404:
 *         description: The account has no profile to override (code APP_PROFILE_NOT_FOUND).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
ownerAppProfilesRouter.get(
  '/',
  authMiddleware,
  ownerReadLimiter,
  asyncHandler(async (req: ProfileRequest, res: Response) => {
    const profiles = await listOwnerProfiles(requireAccountId(req));
    res.json(ownerAppProfileListSchema.parse(profiles));
  }),
);

/**
 * @openapi
 * /users/me/app-profiles/{appId}:
 *   patch:
 *     tags: [Users]
 *     summary: Edit the profile the account shows in one application
 *     description: >-
 *       Sets, per field, either `{ "source": "oxy" }` (show the Oxy default; the stored
 *       override is cleared) or `{ "source": "app", "value": ... }` (show this value; a
 *       blank value still shows the default). Only the fields the application's surface
 *       supports can be named, `{ "source": "oxy" }` included: any other is
 *       `400 FIELD_NOT_SUPPORTED_FOR_APP`. The avatar value is the id of one of the account's
 *       own live files. `linkToOtherProfiles` is the account's own privacy setting. The legal
 *       name is not a field. Send the `version` you read as `If-Match` (`0` when the
 *       account has no override yet); a stale version is `409 APP_PROFILE_VERSION_CONFLICT`.
 *       Every write increments `version`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: appId
 *         required: true
 *         schema: { type: string }
 *       - in: header
 *         name: If-Match
 *         required: false
 *         schema: { type: string, example: '3' }
 *         description: The version read, bare or quoted; `0` means no override yet.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AppProfilePatch'
 *     responses:
 *       200:
 *         description: The updated application profile.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/OwnerAppProfile'
 *       400:
 *         description: Validation failed, or a field the application does not support (code FIELD_NOT_SUPPORTED_FOR_APP).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Missing or invalid bearer token.
 *       404:
 *         description: The application has no profile surface (code APP_PROFILE_NOT_FOUND).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       409:
 *         description: The version changed (code APP_PROFILE_VERSION_CONFLICT).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
ownerAppProfilesRouter.patch(
  '/:appId',
  authMiddleware,
  ownerWriteLimiter,
  validate({ params: appIdParams, body: appProfilePatchSchema }),
  asyncHandler(async (req: ProfileRequest, res: Response) => {
    const profile = await ownerPatch({
      userId: requireAccountId(req),
      applicationId: req.params.appId,
      patch: req.body as AppProfilePatch,
      ifMatch: parseIfMatch(req.header('If-Match')),
    });
    res.json(ownerAppProfileSchema.parse(profile));
  }),
);

/**
 * @openapi
 * /users/me/app-profiles/{appId}:
 *   delete:
 *     tags: [Users]
 *     summary: Reset the profile the account shows in one application to the Oxy default
 *     description: >-
 *       Deletes the override: every field shows the Oxy default again. Answers with the
 *       application profile as it now is (version 0). Idempotent.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: appId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The application profile after the reset.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/OwnerAppProfile'
 *       401:
 *         description: Missing or invalid bearer token.
 *       404:
 *         description: The application has no profile surface (code APP_PROFILE_NOT_FOUND).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
ownerAppProfilesRouter.delete(
  '/:appId',
  authMiddleware,
  ownerWriteLimiter,
  validate({ params: appIdParams }),
  asyncHandler(async (req: ProfileRequest, res: Response) => {
    const profile = await ownerReset({
      userId: requireAccountId(req),
      applicationId: req.params.appId,
    });
    res.json(ownerAppProfileSchema.parse(profile));
  }),
);

// ---------------------------------------------------------------------------
// Application: /app-profiles/self
// ---------------------------------------------------------------------------

export const appAppProfilesRouter = Router();
appAppProfilesRouter.use(noStore);

/**
 * The application and the scopes a request acts with, or a refusal. `null` scopes are
 * an unscoped caller (Oxy's own workload, or a trusted application's own session).
 */
interface AppCaller {
  applicationId: string;
  scopes: readonly string[] | null;
}

/** A user bearer's application, or the refusal: the shared device session is not an application. */
function bearerCaller(req: ProfileRequest, userId: string): AppCaller {
  const applicationId = req.oxyToken?.applicationId;
  if (!applicationId) throw new ForbiddenError('An application session is required');
  // "Not you" is the one not-found: it must not say whether the account exists.
  if (requireAccountId(req) !== userId) throw appProfileNotFound();
  return {
    applicationId,
    scopes: req.thirdPartyApplicationId ? (req.oxyToken?.scopes ?? []) : null,
  };
}

async function readCaller(req: ProfileRequest, userId: string): Promise<AppCaller> {
  const service = req.serviceApp;
  if (service) {
    if (!hasServiceAuthority(service, PROFILE_READ_SCOPE))
      throw new ForbiddenError(`Missing required scope: ${PROFILE_READ_SCOPE}`);
    return { applicationId: service.appId, scopes: null };
  }
  return bearerCaller(req, userId);
}

async function writeCaller(req: ProfileRequest, userId: string): Promise<AppCaller> {
  const service = req.serviceApp;
  if (service) {
    if (service.authority !== 'first_party')
      throw new ForbiddenError(
        'Only the person, or an Oxy service acting for them, can edit a profile',
      );
    const requester = await firstPartyRequesterFor(req, 'app-profiles', 'write');
    if (!requester) throw new ForbiddenError('Name the person to act for with X-Oxy-User-Id');
    if (requester.subjectAccountId !== userId) throw appProfileNotFound();
    return { applicationId: service.appId, scopes: null };
  }
  return bearerCaller(req, userId);
}

/**
 * @openapi
 * /app-profiles/self/users/{userId}:
 *   get:
 *     tags: [Users]
 *     summary: The profile the calling application shows for an account
 *     description: >-
 *       The values the CALLING application shows for the account (the Oxy default, or
 *       the application's own override, per field), where each came from, what the
 *       application supports and the override's `version` (0 when none). The application is
 *       the verified credential's: another application's override is never readable here.
 *       An application's own workload, or a service credential holding `profile:read`, reads
 *       any account; a user bearer bound to the application reads its own account (a third
 *       party's token needs `profile:read`). An application without a profile surface, an
 *       unknown account and an account that is not the bearer's all answer the same 404.
 *       Not stored by any cache.
 *     security: [{ serviceTokenAuth: [] }, { bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The resolved profile for the calling application.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ResolvedAppProfile'
 *       401:
 *         description: Missing or invalid credential.
 *       403:
 *         description: The credential lacks `profile:read`, or the session is not an application's.
 *       404:
 *         description: No such profile for this application (code APP_PROFILE_NOT_FOUND).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
appAppProfilesRouter.get(
  '/self/users/:userId',
  userOrServiceAuthMiddleware,
  appReadLimiter,
  validate({ params: appUserParams }),
  asyncHandler(async (req: ProfileRequest, res: Response) => {
    const { userId } = req.params;
    const caller = await readCaller(req, userId);
    const profile = await readAppProfile(userId, caller.applicationId);
    res.json(resolvedAppProfileSchema.parse(profile));
  }),
);

/**
 * @openapi
 * /app-profiles/self/users/{userId}:
 *   patch:
 *     tags: [Users]
 *     summary: Edit the calling application's own profile of an account
 *     description: >-
 *       Edits ONLY the calling application's override, per field, with the same body as the
 *       account holder's edit except that `linkToOtherProfiles` is refused (400): that is
 *       the account holder's own setting. Allowed for (A) an Oxy workload acting for the
 *       person (`X-Oxy-User-Id`, declared as `oxy:app-profiles`) whose subject is `userId`,
 *       or (B) the person's own bearer bound to the application. A third party's token
 *       needs `profile:read` for the route and `profile:<field>:write` for each field named
 *       (403 APP_PROFILE_SCOPE_REQUIRED names the missing one); Oxy's own applications hold
 *       no scopes. A field the application's surface does not support is
 *       `400 FIELD_NOT_SUPPORTED_FOR_APP`, `{ "source": "oxy" }` included. `If-Match` works as
 *       on the account holder's edit. No surface, unknown account and not-your-account are
 *       one 404.
 *     security: [{ serviceTokenAuth: [] }, { bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *       - in: header
 *         name: If-Match
 *         required: false
 *         schema: { type: string, example: '3' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AppProfilePatch'
 *     responses:
 *       200:
 *         description: The resolved profile for the calling application, after the write.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ResolvedAppProfile'
 *       400:
 *         description: Validation failed, `linkToOtherProfiles` named, or a field the application does not support.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Missing or invalid credential.
 *       403:
 *         description: Not allowed to write (no application session, undeclared service, or a missing field scope).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: No such profile for this application (code APP_PROFILE_NOT_FOUND).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       409:
 *         description: The version changed (code APP_PROFILE_VERSION_CONFLICT).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
appAppProfilesRouter.patch(
  '/self/users/:userId',
  userOrServiceAuthMiddleware,
  appWriteLimiter,
  validate({ params: appUserParams, body: appProfilePatchSchema }),
  asyncHandler(async (req: ProfileRequest, res: Response) => {
    const { userId } = req.params;
    const patch = req.body as AppProfilePatch;
    if (patch.linkToOtherProfiles !== undefined)
      throw new BadRequestError('linkToOtherProfiles can only be changed by the account holder', {
        field: 'linkToOtherProfiles',
      });
    const caller = await writeCaller(req, userId);
    const profile = await appPatch({
      userId,
      applicationId: caller.applicationId,
      patch,
      scopes: caller.scopes,
      ifMatch: parseIfMatch(req.header('If-Match')),
    });
    res.json(resolvedAppProfileSchema.parse(profile));
  }),
);
