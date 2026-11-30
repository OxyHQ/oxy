/**
 * A node ingest refused by a read-only database (SQLSTATE 25006) FAILS, so its
 * per-user BullMQ job is retried with backoff (`queue/nodeIngest.queue.ts`)
 * instead of completing having done nothing under its fixed jobId. Any other
 * database error is still swallowed and recorded, as before.
 */

const mockSelect = jest.fn();
jest.mock('../../config/postgres', () => ({
  getDb: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: () => mockSelect() }) }) }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  }),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { ingestFromNode } from '../nodeSync.service';

function drizzleError(code: string): Error {
  return new Error('Failed query: select …', {
    cause: Object.assign(new Error('refused'), { code }),
  });
}

it('rethrows a read-only refusal so the job is retried', async () => {
  mockSelect.mockRejectedValueOnce(drizzleError('25006'));
  await expect(ingestFromNode('user-1')).rejects.toThrow('Failed query');
});

it('still swallows any other database error', async () => {
  mockSelect.mockRejectedValueOnce(drizzleError('57014'));
  await expect(ingestFromNode('user-1')).resolves.toBeUndefined();
});
