/**
 * `commerceDeclarationProblems` — the rules on the registry's `commerce`
 * declaration (ADR 0076). Each rule has a case it accepts and a case it refuses,
 * so a rule that stopped being checked fails here rather than in Peable.
 */

import {
  commerceDeclarationProblems,
  type CommerceDeclaringApplication,
  type FirstPartyCommerce,
} from '../firstPartyCommerce';

function seller(app: string, overrides: Partial<CommerceDeclaringApplication> = {}) {
  return {
    id: `id-${app}`,
    name: `Seller ${app}`,
    type: 'first_party',
    commerce: { merchant: 'oxy', app },
    ...overrides,
  } satisfies CommerceDeclaringApplication;
}

describe('commerceDeclarationProblems (ADR 0076)', () => {
  it('accepts a first_party application with its exact id selling in its own scope', () => {
    expect(commerceDeclarationProblems([seller('gemies'), seller('oxy_one')])).toEqual([]);
  });

  it('ignores applications that declare nothing, whatever their type', () => {
    expect(
      commerceDeclarationProblems([
        { name: 'Internal', type: 'internal' },
        { name: 'No id', type: 'first_party' },
      ]),
    ).toEqual([]);
  });

  it('refuses a declaration on an application that is not first_party', () => {
    const problems = commerceDeclarationProblems([seller('billing', { type: 'internal' })]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/only a first_party application/);
  });

  it('refuses a declaration on an entry without its exact id', () => {
    const problems = commerceDeclarationProblems([seller('gemies', { id: undefined })]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/exact id/);
  });

  it('refuses any merchant but "oxy"', () => {
    const commerce = { merchant: 'peable', app: 'gemies' } as unknown as FirstPartyCommerce;
    const problems = commerceDeclarationProblems([seller('gemies', { commerce })]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/merchant "peable"/);
  });

  it.each(['ab', 'a1', 'oxy_one', 'homiio_files', `a${'b'.repeat(31)}`])(
    'accepts the app scope %p',
    (app) => {
      expect(commerceDeclarationProblems([seller(app)])).toEqual([]);
    },
  );

  it.each([
    'a',
    '',
    'Gemies',
    'gemiES',
    '1gemies',
    '_gemies',
    'oxy-one',
    'oxy one',
    'oxy.one',
    `a${'b'.repeat(32)}`,
  ])('refuses the app scope %p', (app) => {
    const problems = commerceDeclarationProblems([seller(app)]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/not a lowercase slug/);
  });

  it('refuses a non-string app scope', () => {
    const commerce = { merchant: 'oxy', app: 7 } as unknown as FirstPartyCommerce;
    expect(commerceDeclarationProblems([seller('x7', { commerce })])[0]).toMatch(
      /not a lowercase slug/,
    );
  });

  it('refuses two applications naming the same app scope', () => {
    const problems = commerceDeclarationProblems([
      seller('mention', { id: 'one', name: 'Mention' }),
      seller('mention', { id: 'two', name: 'Mention Studio' }),
    ]);
    expect(problems).toEqual([
      '"Mention Studio" names the app scope "mention", already "Mention"\'s',
    ]);
  });

  it('reports every problem of one entry, not only the first', () => {
    const commerce = { merchant: 'stripe', app: 'Bad' } as unknown as FirstPartyCommerce;
    expect(
      commerceDeclarationProblems([{ name: 'Everything wrong', type: 'internal', commerce }]),
    ).toHaveLength(4);
  });
});
