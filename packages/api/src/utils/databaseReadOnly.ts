/**
 * The database's read-only freeze, answered as what it is: a short, retryable
 * unavailability, never a 500.
 *
 * A database cutover (RDS to PlanetScale, oxy-infra runbook 71) freezes writes
 * by setting `default_transaction_read_only`; for those seconds every INSERT,
 * UPDATE, DELETE and `SELECT … FOR UPDATE/SHARE` fails with SQLSTATE `25006`
 * (`read_only_sql_transaction`) while reads keep working. Unrecognised, each
 * one became a raw 500 (measured on Clarity's cutover, 2026-11-28: ~11k), and
 * a 500 tells a client nothing about whether, or when, to try again.
 *
 * Here it is one answer everywhere: **503, `Retry-After: 5`**, and a CONSTANT
 * body in the API's `{ error, message, details }` shape. Constant matters for
 * sign-in (oxy ADR 0030, `routes/signIn.ts`): the answer must not depend on
 * whether the identifier names an account, and a body with nothing variable
 * in it cannot.
 *
 * The global `errorHandler` and `asyncHandler` recognise it on their own; a
 * handler that catches errors itself and answers 500 calls
 * {@link sendIfDatabaseReadOnly} first.
 */

import { sqlStateOf } from '@oxy.so/db';
import type { Response } from 'express';
import { ApiError, ErrorCodes } from './error';
import { logger } from './logger';

/** Postgres `read_only_sql_transaction`. */
export const READ_ONLY_SQL_TRANSACTION = '25006';

/**
 * What `Retry-After` says. The freeze targets 60 s at most; a client that
 * retries every 5 s with a bounded number of attempts rides it out without
 * piling on.
 */
export const DATABASE_READ_ONLY_RETRY_AFTER_SECONDS = 5;

export const DATABASE_READ_ONLY_MESSAGE =
  'The service is briefly read-only for maintenance. Try again in a few seconds.';

/**
 * Whether `error` is Postgres refusing a write because the database (or the
 * transaction) is read-only — the driver error (its SQLSTATE read through
 * drizzle's wrapper; `sqlStateOf` walks `cause`) or the
 * {@link DatabaseReadOnlyError} a service rethrew it as.
 */
export function isDatabaseReadOnlyError(error: unknown): boolean {
  return error instanceof DatabaseReadOnlyError || sqlStateOf(error) === READ_ONLY_SQL_TRANSACTION;
}

/**
 * The 503 for a read-only database. Thrown by code that wants to say so
 * explicitly; `errorHandler` and `asyncHandler` answer it, header included.
 */
export class DatabaseReadOnlyError extends ApiError {
  public readonly retryAfterSeconds = DATABASE_READ_ONLY_RETRY_AFTER_SECONDS;

  constructor() {
    super(503, DATABASE_READ_ONLY_MESSAGE, ErrorCodes.SERVICE_UNAVAILABLE, {
      retryAfterSeconds: DATABASE_READ_ONLY_RETRY_AFTER_SECONDS,
    });
    this.name = 'DatabaseReadOnlyError';
  }
}

/**
 * Answer the read-only 503: status, `Retry-After`, and the constant body, in
 * the surface's own shape (`res.locals.apiErrorFormat === 'nested'` is the
 * `{ error: { code, message } }` shape organizations, safety and supervision
 * answer in, as `sendAuthFailure` and `sendRateLimited` do).
 */
export function sendDatabaseReadOnly(res: Response): void {
  const refusal = new DatabaseReadOnlyError();
  res.setHeader('Retry-After', String(refusal.retryAfterSeconds));
  res.status(refusal.statusCode).json(
    res.locals?.apiErrorFormat === 'nested'
      ? {
          error: {
            code: 'service_unavailable',
            message: refusal.message,
            details: refusal.details,
          },
        }
      : refusal.toJSON(),
  );
}

/**
 * For a handler that catches its own errors: when `error` is the read-only
 * refusal, answer the 503 and return true (the caller returns); otherwise
 * return false and let the caller answer as it did.
 *
 * A response already started cannot be changed, so it returns false then too.
 */
export function sendIfDatabaseReadOnly(res: Response, error: unknown): boolean {
  if (!isDatabaseReadOnlyError(error) || res.headersSent) return false;
  sendDatabaseReadOnly(res);
  return true;
}

/**
 * Run a boot step that only WRITES when there is something to repair or seed,
 * and let a read-only database skip it instead of failing the boot: otherwise
 * every task ECS starts during a freeze exits and is restarted in a loop until
 * the freeze ends. Any other error still fails the boot.
 */
export async function tolerateReadOnlyAtBoot(
  step: string,
  run: () => Promise<unknown>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (!isDatabaseReadOnlyError(error)) throw error;
    logger.warn(`${step} skipped: the database is read-only; the next boot runs it`);
  }
}

/**
 * Log a background run (a worker tick, a sweep, a periodic job) that failed.
 * A read-only database (a cutover's write freeze) is expected and the next run
 * retries, so it is a warning without the error object, which carries the
 * statement's parameters; anything else is the error it always was.
 */
export function logBackgroundFailure(
  message: string,
  error: unknown,
  context?: Record<string, unknown>,
): void {
  const line = isDatabaseReadOnlyError(error)
    ? `${message}: the database is read-only; the next run retries`
    : undefined;
  const err = error instanceof Error ? error : new Error(String(error));
  if (line) {
    if (context) logger.warn(line, context);
    else logger.warn(line);
  } else if (context) logger.error(message, err, context);
  else logger.error(message, err);
}
