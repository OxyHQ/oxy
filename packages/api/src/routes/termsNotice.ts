/**
 * `/users/me/terms-notice` — the in-app notice of a Terms & Privacy Policy
 * change, which is retired: no account is served one and nothing is recorded.
 * The routes stay because shipped Oxy apps call them, and a `null` notice is
 * what hides their banner.
 *
 * Mounted behind `authMiddleware` and `userRateLimiter` (`server.ts`).
 */

import { Router, type Request, type Response } from 'express';
import {
  dismissTermsNoticeInputSchema,
  OXY_TERMS_VERSION,
  type DismissTermsNoticeInput,
  type TermsNoticeState,
} from '@oxy.so/contracts';
import { validate } from '../middleware/validate';
import { ConflictError } from '../utils/error';

const router = Router();

const NO_NOTICE: TermsNoticeState = { notice: null };

/**
 * @openapi
 * /users/me/terms-notice:
 *   get:
 *     tags: [Users]
 *     summary: The retired in-app notice of a Terms and Privacy Policy change
 *     description: >-
 *       No account is served an in-app notice: the answer is always `notice: null`, and reading
 *       it records nothing. Kept for shipped apps.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: No notice.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [notice]
 *               properties:
 *                 notice:
 *                   type: "null"
 *       401:
 *         description: Missing or invalid bearer token.
 */
router.get('/', (_req: Request, res: Response) => {
  res.json(NO_NOTICE);
});

/**
 * @openapi
 * /users/me/terms-notice/dismiss:
 *   post:
 *     tags: [Users]
 *     summary: Close the retired in-app Terms and Privacy Policy notice
 *     description: >-
 *       Checks the version and records nothing. Kept for shipped apps.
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
 *         description: No notice.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [notice]
 *               properties:
 *                 notice:
 *                   type: "null"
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
  (req: Request, res: Response) => {
    const { version } = req.body as DismissTermsNoticeInput;
    if (version !== OXY_TERMS_VERSION) {
      throw new ConflictError('This is not the current terms version');
    }
    res.json(NO_NOTICE);
  },
);

export default router;
