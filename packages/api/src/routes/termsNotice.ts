/**
 * `/users/me/terms-notice` — the signed-in account's advance notice of a Terms &
 * Privacy Policy change, read and dismissed by every Oxy app.
 *
 * Mounted behind `authMiddleware` and `userRateLimiter` (`server.ts`). The
 * account always comes from the session. No IP is stored or logged.
 */

import { Router, type Response } from 'express';
import {
  dismissTermsNoticeInputSchema,
  type DismissTermsNoticeInput,
  type TermsNoticeState,
} from '@oxy.so/contracts';
import type { AuthRequest } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { dismissTermsNotice, readTermsNotice } from '../services/termsNotice.service';
import { asyncHandler } from '../utils/asyncHandler';
import { UnauthorizedError } from '../utils/error';

const router = Router();

function requireAccountId(req: AuthRequest): string {
  const accountId = req.user?._id?.toString();
  if (!accountId) {
    throw new UnauthorizedError('Authentication required');
  }
  return accountId;
}

/**
 * @openapi
 * /users/me/terms-notice:
 *   get:
 *     tags: [Users]
 *     summary: The signed-in account's notice of a Terms and Privacy Policy change
 *     description: >-
 *       The first read of a personal account that has not been told yet gives it the notice and
 *       starts its 30-day period. An account created at sign-up on the current version has
 *       `acceptedAt` set. Any other kind of account gets `notice: null`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: The notice state.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [notice]
 *               properties:
 *                 notice:
 *                   type: [object, "null"]
 *                   required: [version, termsUrl, privacyUrl, noticedAt, effectiveAt, dismissedAt, acceptedAt]
 *                   properties:
 *                     version: { type: string }
 *                     termsUrl: { type: string, format: uri }
 *                     privacyUrl: { type: string, format: uri }
 *                     noticedAt: { type: string, format: date-time }
 *                     effectiveAt: { type: string, format: date-time }
 *                     dismissedAt: { type: [string, "null"], format: date-time }
 *                     acceptedAt: { type: [string, "null"], format: date-time }
 *       401:
 *         description: Missing or invalid bearer token.
 */
router.get(
  '/',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const state: TermsNoticeState = { notice: await readTermsNotice(requireAccountId(req)) };
    res.json(state);
  }),
);

/**
 * @openapi
 * /users/me/terms-notice/dismiss:
 *   post:
 *     tags: [Users]
 *     summary: Close the in-app Terms and Privacy Policy notice
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [version]
 *             properties:
 *               version: { type: string }
 *     responses:
 *       200:
 *         description: The updated notice state.
 *       400:
 *         description: Validation failed.
 *       401:
 *         description: Missing or invalid bearer token.
 *       409:
 *         description: The version is not the current one.
 */
router.post(
  '/dismiss',
  validate({ body: dismissTermsNoticeInputSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { version } = req.body as DismissTermsNoticeInput;
    const state: TermsNoticeState = {
      notice: await dismissTermsNotice(requireAccountId(req), version),
    };
    res.json(state);
  }),
);

export default router;
