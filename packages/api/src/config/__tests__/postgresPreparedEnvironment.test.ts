import { API_MAX_PREPARED_STATEMENTS, preparedStatementsFromEnvironment } from '../postgres';
import { ConfigurationError } from '../env';

describe('preparedStatementsFromEnvironment', () => {
  it.each([
    [{}, false],
    [{ PG_PREPARED_STATEMENTS: '' }, false],
    [{ PG_PREPARED_STATEMENTS: 'false' }, false],
    [{ PG_PREPARED_STATEMENTS: '0' }, false],
    [{ PG_PREPARED_STATEMENTS: 'true', PG_MAX_PREPARED_STATEMENTS: '0' }, false],
    [{ PG_PREPARED_STATEMENTS: 'TRUE' }, API_MAX_PREPARED_STATEMENTS],
    [{ PG_PREPARED_STATEMENTS: '1', PG_MAX_PREPARED_STATEMENTS: '' }, API_MAX_PREPARED_STATEMENTS],
    [{ PG_PREPARED_STATEMENTS: 'true', PG_MAX_PREPARED_STATEMENTS: '600' }, 600],
  ] as const)('%j → %j', (environment, expected) => {
    const resolved = preparedStatementsFromEnvironment(environment);
    expect(resolved === false ? false : resolved.maxStatements).toBe(expected);
  });

  it.each([
    { PG_PREPARED_STATEMENTS: 'yes please' },
    { PG_PREPARED_STATEMENTS: 'on' },
    { PG_PREPARED_STATEMENTS: 'true', PG_MAX_PREPARED_STATEMENTS: '-1' },
    { PG_PREPARED_STATEMENTS: 'true', PG_MAX_PREPARED_STATEMENTS: '4e2' },
  ])('refuses %j at boot', (environment) => {
    expect(() => preparedStatementsFromEnvironment(environment)).toThrow(ConfigurationError);
  });

  it('reads the bound only when preparing is on', () => {
    expect(
      preparedStatementsFromEnvironment({
        PG_PREPARED_STATEMENTS: 'false',
        PG_MAX_PREPARED_STATEMENTS: 'many',
      }),
    ).toBe(false);
    expect(preparedStatementsFromEnvironment({ PG_MAX_PREPARED_STATEMENTS: 'many' })).toBe(false);
  });

  it('defaults above the 275 statements that carry 99% of oxy-api calls', () => {
    expect(API_MAX_PREPARED_STATEMENTS).toBeGreaterThan(275);
  });
});
