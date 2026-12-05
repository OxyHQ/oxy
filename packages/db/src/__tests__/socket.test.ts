import { QUERY_DEADLINE_EXCEEDED, QueryDeadlineError, isQueryDeadlineError } from '../socket';

describe('isQueryDeadlineError', () => {
  it('matches the error itself (postgres.js 3.x rejects with it)', () => {
    expect(isQueryDeadlineError(new QueryDeadlineError(500))).toBe(true);
    expect(isQueryDeadlineError({ code: QUERY_DEADLINE_EXCEEDED })).toBe(true);
  });

  it('matches it as the cause of the error postgres.js 4.x rejects with', () => {
    const closed = Object.assign(new Error('write CONNECTION_CLOSED'), {
      code: 'CONNECTION_CLOSED',
      cause: new QueryDeadlineError(500),
    });
    expect(isQueryDeadlineError(closed)).toBe(true);
  });

  it('does not match other errors, and survives a cyclic chain', () => {
    expect(isQueryDeadlineError(new Error('boom'))).toBe(false);
    expect(isQueryDeadlineError(null)).toBe(false);
    expect(isQueryDeadlineError('QUERY_DEADLINE_EXCEEDED')).toBe(false);
    const cyclic: { code: string; cause?: unknown } = { code: 'CONNECTION_CLOSED' };
    cyclic.cause = cyclic;
    expect(isQueryDeadlineError(cyclic)).toBe(false);
  });
});
