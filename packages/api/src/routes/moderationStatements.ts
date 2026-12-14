/**
 * `/moderation` — statements of reasons (DSA art. 17) and the directives Oxy
 * sends applications. Design: `docs/moderation/legal-flows-design.md`.
 *
 * Two audiences, kept apart:
 *
 *  - **An application** (a verified service workload; first-party applications
 *    hold every scope, an external one needs `moderation:statements:write` /
 *    `moderation:directives:read`) writes statements, appends events to the ones
 *    it wrote, and reads and acknowledges ITS OWN directives. The application is
 *    the workload's, never a body field.
 *  - **The person** a statement is about reads their statements and nothing
 *    else. Anything that is not theirs is 404, said exactly like no statement.
 */

import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import {
  moderationDirectiveAckSchema,
  moderationDirectiveQuerySchema,
  statementAppealSchema,
  statementEventCreateSchema,
  statementOfReasonsCreateSchema,
  type ModerationDirectiveAck,
  type StatementAppeal,
  type StatementEventCreate,
  type StatementOfReasonsCreate,
} from '@oxy.so/contracts';
import {
  authMiddleware,
  serviceAuthMiddleware,
  type AuthRequest,
  type ServiceAuthRequest,
} from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimiter';
import { userOrServiceAuthMiddleware } from '../middleware/userOrServiceAuth';
import { validate } from '../middleware/validate';
import {
  acknowledgeDirective,
  listDirectives,
} from '../services/legalModeration/moderationDirectives.service';
import {
  appendStatementEvent,
  createStatement,
  getStatementView,
  listStatementViews,
} from '../services/legalModeration/statementOfReasons.service';
import { appealStatement } from '../services/legalModeration/statementAppeals';
import { handleDirectiveAcknowledged } from '../services/legalModeration/directiveAcknowledgements';
import { asyncHandler } from '../utils/asyncHandler';
import { ForbiddenError, UnauthorizedError } from '../utils/error';
import { hasServiceAuthority } from '../utils/serviceAuthority';

const router = express.Router();

const MINUTE_MS = 60 * 1000;

/** The scope an external application needs to write statements (first-party ones hold it). */
export const STATEMENTS_WRITE_SCOPE = 'moderation:statements:write';
/** The scope an external application needs to read and acknowledge its directives. */
export const DIRECTIVES_SCOPE = 'moderation:directives:read';

/** Statements an application may write per minute: a busy enforcement queue, not a flood. */
export const STATEMENTS_PER_MINUTE = 300;
/** Directive reads and acknowledgements an application may make per minute (polling is ≤ 1/min). */
export const DIRECTIVES_PER_MINUTE = 120;
/** A person's reads per minute. */
export const STATEMENT_READS_PER_MINUTE = 60;

const writeLimiter = rateLimit({
  prefix: 'rl:moderation:statements:write:',
  windowMs: MINUTE_MS,
  max: STATEMENTS_PER_MINUTE,
});
const directiveLimiter = rateLimit({
  prefix: 'rl:moderation:directives:',
  windowMs: MINUTE_MS,
  max: DIRECTIVES_PER_MINUTE,
});
const readLimiter = rateLimit({
  prefix: 'rl:moderation:statements:read:',
  windowMs: MINUTE_MS,
  max: STATEMENT_READS_PER_MINUTE,
});

/** The verified workload's application and scope check; 403 otherwise. */
function requireApplication(req: ServiceAuthRequest, scope: string): string {
  const principal = req.serviceApp;
  if (!principal?.appId) throw new UnauthorizedError('This endpoint requires a service credential');
  if (!hasServiceAuthority(principal, scope)) {
    throw new ForbiddenError(`Missing required scope: ${scope}`);
  }
  return principal.appId;
}

const idParams = z.object({ id: z.string().min(1).max(64) }).strict();
const listQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(200).optional(),
  })
  .strict();

/**
 * Write a statement of reasons and tell the person.
 * @response 201 StatementCreatedResponse The statement, how it can be contested and how the person was told.
 * @response 200 StatementCreatedResponse The same request again: the statement it already wrote.
 * @response 400 Error The statement is malformed.
 * @response 404 Error `SUBJECT_NOT_FOUND`: no such account.
 * @response 409 Error `STATEMENT_IDEMPOTENCY_CONFLICT`: the key was used for a different statement.
 */
router.post(
  '/statements',
  writeLimiter,
  serviceAuthMiddleware,
  validate({ body: statementOfReasonsCreateSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const applicationId = requireApplication(req, STATEMENTS_WRITE_SCOPE);
    const created = await createStatement(req.body as StatementOfReasonsCreate, {
      sourceApplicationId: applicationId,
    });
    res.set('Cache-Control', 'no-store');
    res.status(created.replayed ? 200 : 201).json(created);
  }),
);

/**
 * Append an event (a contest opened or decided, the restriction lifted) to a
 * statement this application wrote; the person is told.
 * @response 201 Object The event.
 * @response 200 Object The same event again.
 * @response 404 Error Not a statement this application wrote.
 */
router.post(
  '/statements/:id/events',
  writeLimiter,
  serviceAuthMiddleware,
  validate({ params: idParams, body: statementEventCreateSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const applicationId = requireApplication(req, STATEMENTS_WRITE_SCOPE);
    const event = await appendStatementEvent(
      String(req.params.id),
      req.body as StatementEventCreate,
      { applicationId },
    );
    res.set('Cache-Control', 'no-store');
    res.status(event.replayed ? 200 : 201).json({ id: event.id });
  }),
);

/** The person's own statements, newest first. */
router.get(
  '/statements',
  readLimiter,
  authMiddleware,
  validate({ query: listQuery }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user?._id;
    if (!userId) throw new UnauthorizedError();
    const query = req.query as unknown as z.infer<typeof listQuery>;
    res.set('Cache-Control', 'private, no-store');
    res.json(await listStatementViews(userId, { limit: query.limit, cursor: query.cursor }));
  }),
);

/**
 * One statement: to the person it is about, or to the application that wrote
 * it (which also gets the opaque contest `reference` it stored).
 * @response 404 Error Not a statement of the caller's.
 */
router.get(
  '/statements/:id',
  readLimiter,
  userOrServiceAuthMiddleware,
  validate({ params: idParams }),
  asyncHandler(async (req: Request, res: Response) => {
    const serviceApp = (req as ServiceAuthRequest).serviceApp;
    const userId = (req as AuthRequest).user?._id;
    res.set('Cache-Control', 'private, no-store');
    if (serviceApp) {
      const applicationId = requireApplication(req as ServiceAuthRequest, STATEMENTS_WRITE_SCOPE);
      res.json(
        await getStatementView(String(req.params.id), { kind: 'application', applicationId }),
      );
      return;
    }
    if (!userId) throw new UnauthorizedError();
    res.json(await getStatementView(String(req.params.id), { kind: 'subject', userId }));
  }),
);

/**
 * Appeal a statement Oxy wrote to a jury of reviewers (an upload suspension). Once per
 * statement, before its deadline. A statement an application wrote is appealed through
 * that application (409 `STATEMENT_NOT_APPEALABLE_HERE`).
 * @response 201 Object The appeal was received.
 * @response 409 Error Not appealed here, or already appealed.
 * @response 410 Error The time to appeal is over.
 */
router.post(
  '/statements/:id/appeal',
  readLimiter,
  authMiddleware,
  validate({ params: idParams, body: statementAppealSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user?._id;
    if (!userId) throw new UnauthorizedError();
    const appealed = await appealStatement(
      String(req.params.id),
      userId,
      req.body as StatementAppeal,
    );
    res.set('Cache-Control', 'no-store');
    res.status(201).json(appealed);
  }),
);

/**
 * This application's directives: the feed after a cursor, oldest first, or
 * (`active=true`) what is in force.
 */
router.get(
  '/directives',
  directiveLimiter,
  serviceAuthMiddleware,
  validate({ query: moderationDirectiveQuerySchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const applicationId = requireApplication(req, DIRECTIVES_SCOPE);
    const query = req.query as unknown as z.infer<typeof moderationDirectiveQuerySchema>;
    res.set('Cache-Control', 'no-store');
    res.json(
      await listDirectives(applicationId, {
        after: query.after,
        active: query.active === 'true',
        limit: query.limit,
      }),
    );
  }),
);

/**
 * The application's answer to a directive. Idempotent; 404 for a directive that
 * is not this application's.
 */
router.post(
  '/directives/:id/ack',
  directiveLimiter,
  serviceAuthMiddleware,
  validate({ params: idParams, body: moderationDirectiveAckSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const applicationId = requireApplication(req, DIRECTIVES_SCOPE);
    const acknowledged = await acknowledgeDirective(
      applicationId,
      String(req.params.id),
      req.body as ModerationDirectiveAck,
      handleDirectiveAcknowledged,
    );
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ id: acknowledged.directive.id, acknowledged: true });
  }),
);

export default router;
