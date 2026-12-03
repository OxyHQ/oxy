import { Router } from 'express';
import { z } from 'zod';
import { configuredBillingNamespace } from '../config/billingNamespace';
import { serviceAuthMiddleware, type ServiceAuthRequest } from '../middleware/auth';
import { firstPartyRequesterFor } from '../middleware/firstPartyRequester';
import { validate } from '../middleware/validate';
import {
  readOneCreditBalance,
  reserveOneCredits,
  settleOneCredits,
} from '../services/oneCredits.service';
import { asyncHandler } from '../utils/asyncHandler';
import { ForbiddenError } from '../utils/error';

const router = Router();

const productOperation = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('reserve'),
      operationId: z.string().min(1).max(160),
      credits: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      action: z.literal('settle'),
      operationId: z.string().min(1).max(160),
      credits: z.number().int().nonnegative(),
    })
    .strict(),
]);

async function productCreditSubject(req: ServiceAuthRequest, effect: 'read' | 'write') {
  if (
    req.serviceApp?.authority !== 'first_party' ||
    req.serviceApp.environment !== configuredBillingNamespace().environment ||
    req.serviceRequester
  )
    throw new ForbiddenError('First-party credit authority is required');
  const requester = await firstPartyRequesterFor(req, 'product-credits', effect);
  if (!requester) throw new ForbiddenError('A credit account is required');
  return requester.subjectAccountId;
}

router.get(
  '/product-allowance',
  serviceAuthMiddleware,
  asyncHandler(async (req: ServiceAuthRequest, res) => {
    const userId = await productCreditSubject(req, 'read');
    res.set('Cache-Control', 'no-store');
    res.json({ subjectAccountId: userId, ...(await readOneCreditBalance(userId)) });
  }),
);

router.post(
  '/product-operations',
  serviceAuthMiddleware,
  validate({ body: productOperation }),
  asyncHandler(async (req: ServiceAuthRequest, res) => {
    const userId = await productCreditSubject(req, 'write');
    const input = productOperation.parse(req.body);
    const identity = { userId, lane: 'alia' as const, operationId: input.operationId };
    res.set('Cache-Control', 'no-store');
    if (input.action === 'reserve') {
      res.json({ status: await reserveOneCredits(identity, input.credits) });
      return;
    }
    res.json({ charged: await settleOneCredits(identity, input.credits) });
  }),
);

export default router;
