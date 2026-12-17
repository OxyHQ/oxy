/**
 * `/authority-orders` — orders from public authorities under DSA art. 9 and 10
 * (docs/moderation/legal-flows-design.md §2).
 *
 * Authenticated by the operator's Oxy session: the account's verified mailbox must be on a
 * registered authority (`config/authorityRegistry.ts`), which also decides who the authority is,
 * its member state and where the acknowledgement goes — none of it is in the body. An order is
 * applied at once with nobody reviewing it; every route answers only for the authority's own orders.
 */

import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import {
  authorityCallbackSchema,
  authorityOrderCreateSchema,
  authorityOrderSupplementSchema,
  authorityRegisterSchema,
  authorityRejectSchema,
  type AuthorityCallback,
  type AuthorityOrderCreate,
  type AuthorityOrderSupplement,
  type AuthorityRegister,
  type AuthorityReject,
} from '@oxy.so/contracts';
import { eq } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { users } from '../db/schema';
import {
  authMiddleware,
  serviceAuthMiddleware,
  type AuthRequest,
  type ServiceAuthRequest,
} from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimiter';
import { validate } from '../middleware/validate';
import { OXY_API_HOSTS } from '../services/contentClaims/contentClaimUrls';
import {
  type AuthorityOperator,
  getOrderView,
  listOrderViews,
  readOrderInformation,
  releaseOrderNotice,
  submitAuthorityOrder,
} from '../services/legalModeration/authorityOrders.service';
import { asyncHandler } from '../utils/asyncHandler';
import {
  recordCallback,
  registerAuthority,
  rejectOrder,
  supplementOrder,
} from '../services/legalModeration/authorityOrderVerification.service';
import { ForbiddenError, UnauthorizedError } from '../utils/error';
import { hasServiceAuthority } from '../utils/serviceAuthority';

const router = express.Router();

/** Orders one operator may send per hour: an agency's queue, never a flood. */
export const AUTHORITY_ORDERS_PER_HOUR = 120;

const orderLimiter = rateLimit({
  prefix: 'rl:authority-orders:',
  windowMs: 60 * 60 * 1000,
  max: AUTHORITY_ORDERS_PER_HOUR,
  keyGenerator: (req: Request): string =>
    `authority-orders:${(req as AuthRequest).user?._id ?? 'anonymous'}`,
});

const idParams = z.object({ id: z.string().min(1).max(64) }).strict();
const listQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).strict();

/** The signed-in operator and their mailbox (read, never trusted from the request). */
async function operatorOf(req: AuthRequest): Promise<AuthorityOperator> {
  const userId = req.user?._id;
  if (!userId) throw new UnauthorizedError();
  const [account] = await getDb()
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return { userId, email: account?.email ?? null };
}

function apiHostsFor(req: Request): string[] {
  return [
    ...new Set([...OXY_API_HOSTS, ...(req.headers.host ? [req.headers.host.toLowerCase()] : [])]),
  ];
}

/** The scope an external service needs to verify authorities (Oxy's own services hold it). */
export const AUTHORITY_VERIFY_SCOPE = 'authority-orders:verify';

const verifierLimiter = rateLimit({
  prefix: 'rl:authority-orders:verify:',
  windowMs: 60 * 1000,
  max: 60,
});

/** The verifying service's identity; 403 for anything that is not a first-party service (or one granted the scope). */
function verifier(req: ServiceAuthRequest): string {
  const principal = req.serviceApp;
  if (!principal?.appId) throw new UnauthorizedError('This endpoint requires a service credential');
  if (!hasServiceAuthority(principal, AUTHORITY_VERIFY_SCOPE)) {
    throw new ForbiddenError(`Missing required scope: ${AUTHORITY_VERIFY_SCOPE}`);
  }
  return `service:${principal.appId}`;
}

// ---- Verification (first-party services only; no staff queue) ---------------------------------
// Declared before `/:id` so `internal` is never read as an order id.

/**
 * Register an authority Oxy did not know, once verified: its published contact page, its own mailbox
 * domains. Orders from its mailboxes that were waiting are re-checked (the callback is still required).
 */
router.post(
  '/internal/authorities',
  verifierLimiter,
  serviceAuthMiddleware,
  validate({ body: authorityRegisterSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    verifier(req);
    res.set('Cache-Control', 'no-store');
    res.status(201).json(await registerAuthority(req.body as AuthorityRegister));
  }),
);

/**
 * Record that a callback through the authority's PUBLISHED contact confirmed an order. The contact is
 * the registry's: a body that names one is refused.
 */
router.post(
  '/internal/:id/callback',
  verifierLimiter,
  serviceAuthMiddleware,
  validate({ params: idParams, body: authorityCallbackSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const actor = verifier(req);
    res.set('Cache-Control', 'no-store');
    res.json(await recordCallback(String(req.params.id), req.body as AuthorityCallback, actor));
  }),
);

/** The sender could not be verified: the order ends, nothing was applied. */
router.post(
  '/internal/:id/reject',
  verifierLimiter,
  serviceAuthMiddleware,
  validate({ params: idParams, body: authorityRejectSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const actor = verifier(req);
    await rejectOrder(String(req.params.id), req.body as AuthorityReject, actor);
    res.set('Cache-Control', 'no-store');
    res.json({ rejected: true });
  }),
);

/**
 * Send an order. Applied at once; the response is the order with what became of each target.
 * @response 200 AuthorityOrderView The order (a resubmission of the same `orderReference` answers with the same one).
 * @response 400 Error The order is malformed.
 * @response 403 Error `AUTHORITY_ORDER_KIND_NOT_ALLOWED`, or no mailbox to acknowledge at.
 * An order from an authority Oxy does not know is accepted and HELD (`pending_verification`).
 */
router.post(
  '/',
  authMiddleware,
  orderLimiter,
  validate({ body: authorityOrderCreateSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const view = await submitAuthorityOrder(
      req.body as AuthorityOrderCreate,
      await operatorOf(req),
      {
        apiHosts: apiHostsFor(req),
      },
    );
    res.set('Cache-Control', 'no-store');
    res.json(view);
  }),
);

/** The authority's own orders, newest first. */
router.get(
  '/',
  authMiddleware,
  orderLimiter,
  validate({ query: listQuery }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const query = req.query as unknown as z.infer<typeof listQuery>;
    res.set('Cache-Control', 'no-store');
    res.json({ orders: await listOrderViews(await operatorOf(req), { limit: query.limit }) });
  }),
);

router.get(
  '/:id',
  authMiddleware,
  orderLimiter,
  validate({ params: idParams }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    res.set('Cache-Control', 'no-store');
    res.json(await getOrderView(String(req.params.id), await operatorOf(req)));
  }),
);

/** What an art. 10 order is answered with: a closed set of account data. Each read is logged. */
router.get(
  '/:id/information',
  authMiddleware,
  orderLimiter,
  validate({ params: idParams }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    res.set('Cache-Control', 'no-store');
    res.json(await readOrderInformation(String(req.params.id), await operatorOf(req)));
  }),
);

/**
 * Complete an order that was held for missing elements (`needs_information`); it resumes by itself.
 * @response 409 Error `AUTHORITY_ORDER_NOT_AWAITING_INFORMATION`.
 */
router.post(
  '/:id/supplement',
  authMiddleware,
  orderLimiter,
  validate({ params: idParams, body: authorityOrderSupplementSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    res.set('Cache-Control', 'no-store');
    res.json(
      await supplementOrder(
        String(req.params.id),
        await operatorOf(req),
        req.body as AuthorityOrderSupplement,
        { apiHosts: apiHostsFor(req) },
      ),
    );
  }),
);

/** The authority lifts its prohibition (or delay) on telling the person. */
router.post(
  '/:id/release-notice',
  authMiddleware,
  orderLimiter,
  validate({ params: idParams }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    res.set('Cache-Control', 'no-store');
    res.json(await releaseOrderNotice(String(req.params.id), await operatorOf(req)));
  }),
);

export default router;
