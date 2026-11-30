/**
 * A mocked SQLSTATE 25006 (`read_only_sql_transaction`), shaped the way the
 * driver and drizzle produce it, answered as 503 with `Retry-After: 5` and the
 * constant body by every way oxy-api answers an error: the global
 * `errorHandler` (Express 5 forwards a rejected handler there), `asyncHandler`,
 * and a handler that catches its own errors and calls the guard.
 *
 * `routes/__tests__/readOnlyFreeze.test.ts` does the same against a real
 * read-only Postgres.
 */

import express, { type Request, type Response } from 'express';
import request from 'supertest';

jest.mock('../logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { errorHandler } from '../../middleware/errorHandler';
import { asyncHandler } from '../asyncHandler';
import {
  DatabaseReadOnlyError,
  isDatabaseReadOnlyError,
  logBackgroundFailure,
  sendIfDatabaseReadOnly,
  tolerateReadOnlyAtBoot,
} from '../databaseReadOnly';
import { logger } from '../logger';

/** What postgres.js rejects with: an Error carrying the SQLSTATE in `code`. */
function driverError(code: string): Error {
  return Object.assign(new Error('cannot execute INSERT in a read-only transaction'), { code });
}

/** What drizzle rethrows: its own Error, the driver's underneath as `cause`. */
function drizzleError(code: string): Error {
  return new Error('Failed query: insert into "sessions" …', { cause: driverError(code) });
}

const BODY = {
  error: 'SERVICE_UNAVAILABLE',
  message: 'The service is briefly read-only for maintenance. Try again in a few seconds.',
  details: { retryAfterSeconds: 5 },
};

function appThrowing(error: Error) {
  const app = express();
  // Express 5 forwards a rejected handler's error to the error handler.
  app.post('/plain', async () => {
    throw error;
  });
  app.post(
    '/wrapped',
    asyncHandler(async () => {
      throw error;
    }),
  );
  // The hand-rolled shape: catch, log, answer 500 — guarded first.
  app.post('/own-catch', async (_req: Request, res: Response) => {
    try {
      throw error;
    } catch (caught) {
      if (sendIfDatabaseReadOnly(res, caught)) return;
      res.status(500).json({ message: 'Internal server error' });
    }
  });
  app.post('/nested', async (_req: Request, res: Response) => {
    res.locals.apiErrorFormat = 'nested';
    if (!sendIfDatabaseReadOnly(res, error)) res.status(500).end();
  });
  app.use(errorHandler);
  return app;
}

describe('isDatabaseReadOnlyError', () => {
  it('matches 25006 bare, through drizzle, and as the rethrown DatabaseReadOnlyError', () => {
    expect(isDatabaseReadOnlyError(driverError('25006'))).toBe(true);
    expect(isDatabaseReadOnlyError(drizzleError('25006'))).toBe(true);
    expect(isDatabaseReadOnlyError(new DatabaseReadOnlyError())).toBe(true);
  });

  it('matches nothing else', () => {
    expect(isDatabaseReadOnlyError(drizzleError('23505'))).toBe(false);
    expect(isDatabaseReadOnlyError(drizzleError('57014'))).toBe(false);
    expect(isDatabaseReadOnlyError(new Error('25006'))).toBe(false);
    expect(isDatabaseReadOnlyError(undefined)).toBe(false);
  });
});

describe.each([
  ['errorHandler (Express 5 rejection)', '/plain'],
  ['asyncHandler', '/wrapped'],
  ['a handler that catches its own errors', '/own-catch'],
])('a mocked 25006 through %s', (_name, path) => {
  it.each([
    ['bare', driverError('25006')],
    ['wrapped by drizzle', drizzleError('25006')],
    ['rethrown by a service', new DatabaseReadOnlyError()],
  ])('(%s) is 503 with Retry-After: 5 and the constant body', async (_shape, error) => {
    const res = await request(appThrowing(error)).post(path);
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.body).toEqual(BODY);
  });

  it('leaves any other driver error a 500 without Retry-After', async () => {
    // NEGATIVE CONTROL: the mapping is the SQLSTATE, not "any database error".
    const res = await request(appThrowing(drizzleError('23505'))).post(path);
    expect(res.status).toBe(500);
    expect(res.headers['retry-after']).toBeUndefined();
  });
});

it('answers in the nested shape on a surface that uses it', async () => {
  const res = await request(appThrowing(drizzleError('25006'))).post('/nested');
  expect(res.status).toBe(503);
  expect(res.headers['retry-after']).toBe('5');
  expect(res.body).toEqual({
    error: { code: 'service_unavailable', message: BODY.message, details: BODY.details },
  });
});

describe('tolerateReadOnlyAtBoot', () => {
  it('lets a boot step refused by a read-only database pass, so the task does not crash-loop', async () => {
    await expect(
      tolerateReadOnlyAtBoot('step', async () => {
        throw drizzleError('25006');
      }),
    ).resolves.toBeUndefined();
  });

  it('still fails the boot on any other error', async () => {
    await expect(
      tolerateReadOnlyAtBoot('step', async () => {
        throw drizzleError('42P01');
      }),
    ).rejects.toThrow('Failed query');
  });
});

describe('logBackgroundFailure', () => {
  beforeEach(() => jest.clearAllMocks());

  it('is a warning, without the error object, when the database is read-only', () => {
    logBackgroundFailure('[Outbox] Batch failed', drizzleError('25006'), { component: 'outbox' });
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[Outbox] Batch failed: the database is read-only; the next run retries',
      { component: 'outbox' },
    );
  });

  it('is still an error for anything else', () => {
    const error = drizzleError('57014');
    logBackgroundFailure('[Outbox] Batch failed', error);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith('[Outbox] Batch failed', error);
  });
});
