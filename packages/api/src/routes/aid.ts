/**
 * `/aid` — aid decisions (ADR 0071).
 *
 * A person reads their own decisions. Only Oxy staff write one, and the signer
 * is the staff session: no field names it. Third-party application tokens reach
 * none of these routes.
 */
import { Router, type Request, type Response } from 'express';
import { recordAidDecisionSchema, type RecordAidDecisionInput } from '@oxy.so/contracts';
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
