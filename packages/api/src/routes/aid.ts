/**
 * `/aid` — aid decisions (ADR 0071) and the applicant's requests for a jury
 * review of a denial (ADR 0072).
 *
 * A person reads their own decisions and asks for their review. Only Oxy staff
 * write a decision, and the signer is the staff session: no field names it.
 * Third-party application tokens reach none of these routes.
 */
import { Router, type Request, type Response } from 'express';
import {
  appealAidReviewSchema,
  recordAidDecisionSchema,
  requestAidReviewSchema,
  type AppealAidReviewInput,
  type RecordAidDecisionInput,
  type RequestAidReviewInput,
} from '@oxy.so/contracts';
import type { z } from 'zod';
import { authMiddleware, type AuthRequest } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimiter';
import { requireStaff } from '../middleware/requireStaff';
import { validate } from '../middleware/validate';
import { aidDecisionParams, staffAidDecisionsQuery } from '../schemas/aid.schemas';
import {
  listOwnAidDecisions,
  listStaffAidDecisions,
  readOwnAidDecision,
  recordAidDecision,
} from '../services/aidDecisions.service';
import {
  appealAidReview,
  listAidReviewsAwaitingStaff,
  readAidReview,
  requestAidReview,
} from '../services/aidReviews.service';
import { asyncHandler, sendSuccess } from '../utils/asyncHandler';
import { UnauthorizedError } from '../utils/error';
import { hashedIpKey } from '../utils/ipKey';

const router = Router();

const aidLimiter = rateLimit({
  prefix: 'rl:aid:',
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many requests. Please slow down.',
  keyGenerator: (req: Request): string => {
    const userId = (req as AuthRequest).user?.id;
    return userId ? `aid:${userId}` : `aid:ip:${hashedIpKey(req)}`;
  },
});

function accountId(req: AuthRequest): string {
  const id = req.user?.id;
  if (!id) throw new UnauthorizedError('Authentication required');
  return id;
}

router.use(authMiddleware, aidLimiter);

/** GET /aid/decisions — the signed-in person's aid decisions, newest first. */
router.get(
  '/decisions',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, { decisions: await listOwnAidDecisions(accountId(req)) });
  }),
);

/** GET /aid/decisions/:decisionId — one of the signed-in person's decisions. */
router.get(
  '/decisions/:decisionId',
  validate({ params: aidDecisionParams }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { decisionId } = req.params as z.infer<typeof aidDecisionParams>;
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, await readOwnAidDecision(accountId(req), decisionId));
  }),
);

/** GET /aid/decisions/:decisionId/review — the review the person asked for, or null. */
router.get(
  '/decisions/:decisionId/review',
  validate({ params: aidDecisionParams }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { decisionId } = req.params as z.infer<typeof aidDecisionParams>;
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, { review: await readAidReview(accountId(req), decisionId) });
  }),
);

/** POST /aid/decisions/:decisionId/review — consent and ask a jury to review a denial. */
router.post(
  '/decisions/:decisionId/review',
  validate({ params: aidDecisionParams, body: requestAidReviewSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { decisionId } = req.params as z.infer<typeof aidDecisionParams>;
    const review = await requestAidReview(
      accountId(req),
      decisionId,
      req.body as RequestAidReviewInput,
    );
    sendSuccess(res, { review }, 201);
  }),
);

/** POST /aid/decisions/:decisionId/review/appeal — appeal to a new jury. */
router.post(
  '/decisions/:decisionId/review/appeal',
  validate({ params: aidDecisionParams, body: appealAidReviewSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { decisionId } = req.params as z.infer<typeof aidDecisionParams>;
    const { statement } = req.body as AppealAidReviewInput;
    sendSuccess(res, { review: await appealAidReview(accountId(req), decisionId, statement) });
  }),
);

/** GET /aid/staff/reviews — Oxy staff: overturned denials still waiting for a person. */
router.get(
  '/staff/reviews',
  requireStaff,
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, { reviews: await listAidReviewsAwaitingStaff() });
  }),
);

/** GET /aid/staff/decisions?applicantAccountId= — Oxy staff: one applicant's decisions. */
router.get(
  '/staff/decisions',
  requireStaff,
  validate({ query: staffAidDecisionsQuery }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { applicantAccountId } = req.query as unknown as z.infer<typeof staffAidDecisionsQuery>;
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, { decisions: await listStaffAidDecisions(applicantAccountId) });
  }),
);

/** POST /aid/staff/decisions — Oxy staff: record and sign a decision. */
router.post(
  '/staff/decisions',
  requireStaff,
  validate({ body: recordAidDecisionSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const decision = await recordAidDecision(accountId(req), req.body as RecordAidDecisionInput);
    sendSuccess(res, decision, 201);
  }),
);

export default router;
