import { integerCheck, utf16MaxLength, utf16MinLength } from '@oxy.so/contracts';
/**
 * `GET /account-events` — the pull feed of account events addressed to the
 * calling application (OxyHQ/Mention#1169).
 *
 * The reconciliation safety net behind the webhook push: a relying party that
 * missed a push — it was down past the retry window, it registered no webhook,
 * the delivery was dead-lettered — reads the same signed tokens from a cursor
 * and erases. See `services/accountEvents.service.ts` and
 * `docs/identity/account-events.md`.
 *
 * Any application with a valid service token may call it, and each sees ONLY
 * the events it was a recipient of, so the feed discloses nothing the push did
 * not already send it. `?types=account.deleted,profile.updated` widens the
 * default (`account.deleted` only); a `profile.updated` entry carries the fields
 * that changed for THIS application and nothing about any other. A user session is refused: this is server-to-server.
 */

import express from 'express';
import { z } from 'zod';
import { serviceAuthMiddleware, type ServiceAuthRequest } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimiter';
import { validate } from '../middleware/validate';
import { ACCOUNT_EVENT_TYPES, type AccountEventType } from '../db/schema/accountEvents';
import {
  ACCOUNT_EVENT_FEED_MAX_LIMIT,
  DEFAULT_ACCOUNT_EVENT_FEED_TYPES,
  listAccountEventsForApplication,
} from '../services/accountEvents.service';
import { asyncHandler, sendSuccess } from '../utils/asyncHandler';
import { UnauthorizedError } from '../utils/error';

const router = express.Router();

/** Keyed on the calling application (verified off the token), never an IP. */
const accountEventFeedLimiter = rateLimit({
  prefix: 'rl:account-events:',
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: (req) => (req as ServiceAuthRequest).serviceApp?.appId ?? 'unknown',
});

/**
 * `types`: a comma list of event types to serve. Absent, the feed carries
 * `account.deleted` only, so a consumer written before `profile.updated` existed
 * (its verifier throws on an unknown event) never receives one it cannot parse.
 */
const accountEventTypesParam = z
  .string()
  .check(utf16MaxLength(128))
  .refine(
    (value) =>
      value
        .split(',')
        .every((type) => (ACCOUNT_EVENT_TYPES as readonly string[]).includes(type.trim())),
    { message: `types must be a comma list of: ${ACCOUNT_EVENT_TYPES.join(', ')}` },
  );

const accountEventFeedQuery = z.object({
  /** An event id previously returned as `nextCursor`. Opaque to the caller. */
  after: z.string().check(utf16MinLength(1)).check(utf16MaxLength(128)).optional(),
  limit: z.coerce
    .number()
    .check(integerCheck())
    .min(1)
    .max(ACCOUNT_EVENT_FEED_MAX_LIMIT)
    .optional(),
  types: accountEventTypesParam.optional(),
});

router.get(
  '/',
  serviceAuthMiddleware,
  accountEventFeedLimiter,
  validate({ query: accountEventFeedQuery }),
  asyncHandler(async (req: ServiceAuthRequest, res) => {
    const appId = req.serviceApp?.appId;
    if (!appId) throw new UnauthorizedError('Service authentication required');
    const { after, limit, types } = accountEventFeedQuery.parse(req.query);
    const served: readonly AccountEventType[] = types
      ? ACCOUNT_EVENT_TYPES.filter((type) =>
          types.split(',').some((requested) => requested.trim() === type),
        )
      : DEFAULT_ACCOUNT_EVENT_FEED_TYPES;
    sendSuccess(res, await listAccountEventsForApplication(appId, { after, limit, types: served }));
  }),
);

export default router;
