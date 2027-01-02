/**
 * Customer-support email Oxy sends for Gemies.
 *
 * Mounted at `/support`. Only Gemies' backend may call it, by its own workload
 * identity: there is no scope an external application could be granted. Who may be
 * the sender, and what a repeat answers, is `services/supportEmail.service.ts`.
 */

import express, { type NextFunction, type Response } from 'express';
import type { z } from 'zod';
import { ALIA_APPLICATION_ID } from '../config/firstPartyApplications';
import { serviceAuthMiddleware, type ServiceAuthRequest } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimiter';
import { parseValidatedRequestValue, validate } from '../middleware/validate';
import {
  type SupportEmailBody,
  supportEmailIdempotencyKeySchema,
  type supportEmailResponseSchema,
  supportEmailSchema,
} from '../schemas/supportEmail.schemas';
import { acceptSupportEmail } from '../services/supportEmail.service';
import { asyncHandler } from '../utils/asyncHandler';
import { serviceRateLimitKey } from '../utils/serviceRateLimitKey';

const router = express.Router();

/** `serviceAuthMiddleware` has re-read the principal live. */
function requireGemiesBackend(req: ServiceAuthRequest, res: Response, next: NextFunction) {
  const service = req.serviceApp;
  if (service?.authority === 'first_party' && service.appId === ALIA_APPLICATION_ID) return next();
  return res.status(403).json({
    error: 'FORBIDDEN',
    message: 'Support email is sent only by the Gemies backend',
  });
}

const supportEmailLimiter = rateLimit({
  prefix: 'rl:support:email:',
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: (req) => serviceRateLimitKey((req as ServiceAuthRequest).serviceApp),
});

/**
 * Send one support reply to a customer, from the support address.
 *
 * `Idempotency-Key` is required: a repeat answers 202 with `replayed: true` and
 * sends nothing. 202 means queued, with retries. 422 `details.reason` is
 * `sender_not_allowed`, `recipient_not_allowed`, `recipient_suppressed` or
 * `idempotency_key_reused`; 503 when no outbound relay is configured.
 * @response 202 supportEmailResponseSchema Accepted; delivery follows.
 */
router.post(
  '/email',
  serviceAuthMiddleware,
  requireGemiesBackend,
  supportEmailLimiter,
  validate({ body: supportEmailSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const idempotencyKey = parseValidatedRequestValue(
      supportEmailIdempotencyKeySchema,
      req.header('Idempotency-Key'),
    );
    const { replayed } = await acceptSupportEmail({
      applicationId: ALIA_APPLICATION_ID,
      idempotencyKey,
      email: req.body as SupportEmailBody,
    });
    const answer: z.input<typeof supportEmailResponseSchema> = { accepted: true, replayed };
    res.status(202).json(answer);
  }),
);

export default router;
