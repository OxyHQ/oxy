import { authorityOrderCreateSchema } from '@oxy.so/contracts';
import {
  AUTHORITY_REGISTRY,
  type AuthorityEntry,
  findAuthorityForEmail,
} from '../authorityRegistry';
import { geoBlockValue } from '../../services/legalModeration/fileGeoRestrictions';

const registry: AuthorityEntry[] = [
  {
    id: 'es-court',
    name: 'A court',
    memberState: 'ES',
    kind: 'court',
    emailDomains: ['justicia.example'],
    orderKinds: ['illegal_content'],
  },
];

describe('the authority registry', () => {
  it('ships with no authority until Legal adds one: nobody may send an order by accident', () => {
    expect(AUTHORITY_REGISTRY).toEqual([]);
    expect(findAuthorityForEmail('officer@justicia.example')).toBeNull();
  });

  it('matches a mailbox on the domain or a subdomain of it, and nothing that only looks like it', () => {
    expect(findAuthorityForEmail('Officer@Justicia.Example', registry)?.id).toBe('es-court');
    expect(findAuthorityForEmail('officer@madrid.justicia.example', registry)?.id).toBe('es-court');
    expect(findAuthorityForEmail('officer@notjusticia.example', registry)).toBeNull();
    expect(findAuthorityForEmail('officer@justicia.example.evil.test', registry)).toBeNull();
    expect(findAuthorityForEmail('justicia.example', registry)).toBeNull();
    expect(findAuthorityForEmail(null, registry)).toBeNull();
    expect(findAuthorityForEmail('@justicia.example', registry)).toBeNull();
  });
});

describe('the order schema', () => {
  const art9 = {
    kind: 'illegal_content',
    orderReference: 'ES-1',
    legalBasis: 'Article 510',
    reasons: 'Illegal.',
    issuedAt: '2026-12-14T09:00:00Z',
    targets: ['https://mention.org/p/1'],
  };

  it('defaults to restricting in the authority’s own territory, telling the person', () => {
    const parsed = authorityOrderCreateSchema.parse(art9);
    expect(parsed.action).toBe('geo_restrict');
    expect(parsed.userNotice).toEqual({ mode: 'allowed' });
  });

  it.each([
    ['no content named', { targets: [] }],
    ['removal everywhere with no justification', { action: 'remove' }],
    ['a delayed notice with no date', { userNotice: { mode: 'delayed' } }],
    [
      'a date on a notice that is not delayed',
      { userNotice: { mode: 'allowed', notifyAfter: '2027-01-01T00:00:00Z' } },
    ],
    ['a recipient on an art. 9 order', { subject: { handle: 'x' } }],
    ['a non-https link', { targets: ['http://mention.org/p/1'] }],
    ['a lowercase country', { territorialScope: ['es'] }],
    ['an unknown key', { authority: 'es-court' }],
  ])('refuses %s', (_name, patch) => {
    expect(authorityOrderCreateSchema.safeParse({ ...art9, ...patch }).success).toBe(false);
  });

  it('wants exactly one recipient and what is asked for on an art. 10 order', () => {
    const art10 = {
      kind: 'information',
      orderReference: 'ES-2',
      legalBasis: 'Article 588 ter',
      reasons: 'Investigation.',
      issuedAt: '2026-12-14T09:00:00Z',
    };
    expect(
      authorityOrderCreateSchema.safeParse({
        ...art10,
        subject: { handle: 'a' },
        informationRequested: 'Data',
      }).success,
    ).toBe(true);
    expect(
      authorityOrderCreateSchema.safeParse({
        ...art10,
        subject: { handle: 'a', accountId: 'b' },
        informationRequested: 'Data',
      }).success,
    ).toBe(false);
    expect(
      authorityOrderCreateSchema.safeParse({ ...art10, informationRequested: 'Data' }).success,
    ).toBe(false);
    expect(
      authorityOrderCreateSchema.safeParse({ ...art10, subject: { handle: 'a' } }).success,
    ).toBe(false);
  });
});

describe('what the Worker reads from an object', () => {
  it('is the union of the active restrictions, sorted, and everywhere wins', () => {
    expect(geoBlockValue([])).toBeNull();
    expect(geoBlockValue([{ countries: ['FR', 'DE'] }, { countries: ['DE', 'ES'] }])).toBe(
      'DE,ES,FR',
    );
    expect(geoBlockValue([{ countries: ['DE'] }, { countries: ['*'] }])).toBe('*');
  });
});
