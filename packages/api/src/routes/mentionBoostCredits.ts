import {
  mentionBoostCreditBalanceSchema,
  mentionBoostCreditConsumeRequestSchema,
  mentionBoostCreditReadQuerySchema,
  mentionBoostCreditReceiptSchema,
  mentionBoostCreditResolveRequestSchema,
} from '@oxy.so/contracts';
import { type Response, Router } from 'express';
import { type ServiceAuthRequest, serviceAuthMiddleware } from '../middleware/auth';
import { firstPartyRequesterFor } from '../middleware/firstPartyRequester';
import { validate } from '../middleware/validate';
import { MENTION_APPLICATION_ID } from '../scripts/seedOxyApplicationsSpecs';
import {
  consumeBoostCredit,
  readBoostCreditBalance,
  resolveBoostCredit,
} from '../services/mentionBoostCredit.service';
import { ApiError } from '../utils/error';

/**
 * The Business Mention Boost allowance, served to Mention's workload (ADR 0066 receiver
 * `oxy:mention-boost`, the same declaration the legacy Boost checkout routes use). Mention
 * spends the allowance before it charges a card; Oxy never touches a payment provider here.
 * Contract: docs/products/mention-boost-checkout.md, "Business Boost credit".
 */
const router = Router();

function withMentionBoostCredit(
  effect: 'read' | 'write',
  action: (accountId: string, req: ServiceAuthRequest) => Promise<unknown>,
) {
  return async (req: ServiceAuthRequest, res: Response) => {
    res.set('Cache-Control', 'no-store');
    if (req.serviceApp?.appId !== MENTION_APPLICATION_ID || req.serviceRequester)
      return res.status(403).json({ error: 'FORBIDDEN' });
    try {
      const payer = await firstPartyRequesterFor(req, 'mention-boost', effect);
      if (!payer || payer.principalAccountId !== payer.subjectAccountId)
        return res.status(403).json({ error: 'FORBIDDEN' });
      return res.json(await action(payer.subjectAccountId, req));
    } catch (error) {
      if (error instanceof ApiError)
        return res.status(error.statusCode).json({ error: error.code });
      return res.status(503).json({ error: 'BOOST_CREDIT_UNAVAILABLE' });
    }
  };
}

/** Read the payer's current Business Boost allowance in the checkout currency.
 * @response 200 mentionBoostCreditBalanceSchema Remaining allowance and its monthly period; zero and null periods when the payer has none.
 * @response 422 Error The checkout currency has no configured equivalent (BOOST_CREDIT_CURRENCY_UNSUPPORTED).
 */
router.get(
  '/',
  serviceAuthMiddleware,
  validate({ query: mentionBoostCreditReadQuerySchema }),
  withMentionBoostCredit('read', async (accountId, req) =>
    mentionBoostCreditBalanceSchema.parse(
      await readBoostCreditBalance(
        accountId,
        mentionBoostCreditReadQuerySchema.parse(req.query).currency,
      ),
    ),
  ),
);

/** Debit the allowance for one contribution, before any card charge. Idempotent on the checkout key.
 * @response 200 mentionBoostCreditReceiptSchema The frozen credit and payable split.
 * @response 409 Error The period changed since the read (BOOST_CREDIT_PERIOD_CHANGED) or the key was reused with other terms (IDEMPOTENCY_CONFLICT).
 * @response 422 Error The checkout currency has no configured equivalent (BOOST_CREDIT_CURRENCY_UNSUPPORTED).
 */
router.post(
  '/consume',
  serviceAuthMiddleware,
  validate({ body: mentionBoostCreditConsumeRequestSchema }),
  withMentionBoostCredit('write', async (accountId, req) =>
    mentionBoostCreditReceiptSchema.parse(
      await consumeBoostCredit(accountId, mentionBoostCreditConsumeRequestSchema.parse(req.body)),
    ),
  ),
);

/** Record the verified outcome of the payable remainder of a held debit.
 * @response 200 mentionBoostCreditReceiptSchema The receipt in its resolved state.
 * @response 404 Error No debit exists for the key (BOOST_CREDIT_NOT_FOUND).
 * @response 409 Error The debit is already final (BOOST_CREDIT_SETTLED) or resolved the other way (IDEMPOTENCY_CONFLICT).
 */
router.post(
  '/resolve',
  serviceAuthMiddleware,
  validate({ body: mentionBoostCreditResolveRequestSchema }),
  withMentionBoostCredit('write', async (accountId, req) =>
    mentionBoostCreditReceiptSchema.parse(
      await resolveBoostCredit(accountId, mentionBoostCreditResolveRequestSchema.parse(req.body)),
    ),
  ),
);

export default router;
