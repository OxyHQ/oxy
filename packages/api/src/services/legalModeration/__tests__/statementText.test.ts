import {
  OXY_SYSTEM_NOTIFICATION_MESSAGE_MAX,
  OXY_SYSTEM_NOTIFICATION_TITLE_MAX,
  STATEMENT_REFERENCE_PATTERN,
  statementAppealUrl,
  statementOfReasonsCreateSchema,
} from '@oxy.so/contracts';
import { newStatementReference, requestDigest } from '../statementOfReasons.service';
import {
  statementEmail,
  statementEventEmail,
  statementNotificationText,
  truncate,
  type StatementTextInput,
} from '../statementText';

const base: StatementTextInput = {
  reference: 'SOR-ABCD-2345',
  restrictionType: 'content_removed',
  decisionBasis: 'jury',
  detectionAutomated: false,
  decisionAutomated: false,
  groundKind: 'terms_violation',
  groundCode: 'community.harassment',
  legalGround: null,
  termsGround: 'Community Rules §3',
  facts: 'A jury of five reviewers found the post harassed another person.',
  contentSummary: 'Your post “Sunrise”',
  territorialScope: null,
  effectiveAt: new Date('2026-12-14T10:00:00Z'),
  expiresAt: null,
  redress: [
    {
      kind: 'internal_appeal',
      text: 'Ask a jury to look again.',
      url: statementAppealUrl('abc'),
      authority: null,
      memberState: null,
    },
    { kind: 'out_of_court', text: 'Out of court.', url: null, authority: null, memberState: null },
    { kind: 'court', text: 'A court.', url: null, authority: null, memberState: null },
  ],
  contestUrl: statementAppealUrl('abc'),
};

describe('statement text', () => {
  it('fits the notification CHECKs however long the inputs are', () => {
    const long = { ...base, contentSummary: 'x'.repeat(5000), termsGround: 'y'.repeat(5000) };
    const { title, message } = statementNotificationText(long);
    expect(title.length).toBeLessThanOrEqual(OXY_SYSTEM_NOTIFICATION_TITLE_MAX);
    expect(message.length).toBeLessThanOrEqual(OXY_SYSTEM_NOTIFICATION_MESSAGE_MAX);
    expect(message.endsWith('…')).toBe(true);
  });

  it('states every element of DSA art. 17(3) in the email', () => {
    const { subject, paragraphs } = statementEmail(base);
    const text = paragraphs.join('\n');
    expect(subject).toContain('SOR-ABCD-2345');
    expect(text).toContain('Your post “Sunrise” was removed');
    expect(text).toContain('Where: everywhere');
    expect(text).toContain('From 2026-12-14, with no end date');
    expect(text).toContain('Facts and circumstances: A jury of five reviewers');
    expect(text).toContain(
      'Ground: the content or the account is incompatible with the terms. Community Rules §3',
    );
    expect(text).toContain('not identified by automated means');
    expect(text).toContain('taken by a jury of people, not by a machine');
    expect(text).toContain(statementAppealUrl('abc'));
    expect(text).toContain('Out of court.');
    expect(text).toContain('A court.');
  });

  it('says an authority decided, and where to take it', () => {
    const text = statementEmail({
      ...base,
      decisionBasis: 'authority',
      groundKind: 'illegal_content',
      legalGround: 'Order 123 under art. 9 DSA',
      redress: [
        {
          kind: 'authority',
          text: 'Contact the Authority (ES).',
          url: null,
          authority: 'Authority',
          memberState: 'ES',
        },
      ],
      contestUrl: null,
    }).paragraphs.join('\n');
    expect(text).toContain("public authority's order, not by Oxy");
    expect(text).toContain('Contact the Authority (ES).');
  });

  it('states a territorial scope and an end date', () => {
    const text = statementEmail({
      ...base,
      territorialScope: ['DE', 'FR'],
      expiresAt: new Date('2027-01-01T00:00:00Z'),
    }).paragraphs.join('\n');
    expect(text).toContain('Where: in DE, FR only.');
    expect(text).toContain('until 2027-01-01');
  });

  it('writes the follow-up of a decided contest', () => {
    const upheld = statementEventEmail('SOR-ABCD-2345', {
      type: 'contest_decided',
      outcome: 'upheld',
      factsSummary: 'The jury agreed.',
    });
    expect(upheld.paragraphs.join('\n')).toContain('The decision stands.');
    expect(upheld.paragraphs.join('\n')).toContain('court');
    const overturned = statementEventEmail('SOR-ABCD-2345', {
      type: 'contest_decided',
      outcome: 'overturned',
    });
    expect(overturned.paragraphs.join('\n')).not.toContain('court');
  });

  it('truncates with an ellipsis at the bound', () => {
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 4)).toBe('abc');
  });
});

describe('statement identifiers', () => {
  it('builds references in the documented format', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(newStatementReference()).toMatch(STATEMENT_REFERENCE_PATTERN);
    }
  });

  it('digests a request the same whatever its key order', () => {
    expect(requestDigest({ a: 1, b: { c: [1, 2], d: undefined } })).toBe(
      requestDigest({ b: { d: undefined, c: [1, 2] }, a: 1 }),
    );
    expect(requestDigest({ a: 1 })).not.toBe(requestDigest({ a: 2 }));
  });
});

describe('statement create schema', () => {
  const valid = {
    idempotencyKey: 'crowdsource:dec1:1:restrict',
    subjectUserId: 'user1',
    restrictionType: 'content_removed',
    trigger: 'jury_verdict',
    decisionBasis: 'jury',
    detectionAutomated: false,
    decisionAutomated: false,
    ground: { kind: 'terms_violation', code: 'community.harassment', terms: 'Rules §3' },
    facts: 'Because.',
    content: { entityType: 'post', entityId: 'p1', summary: 'Your post' },
    contest: { kind: 'jury_appeal', handler: 'application' },
    sourceType: 'crowdsource_decision',
    sourceId: 'dec1',
  };

  it('accepts a jury decision about a post', () => {
    const parsed = statementOfReasonsCreateSchema.parse(valid);
    expect(parsed.territorialScope).toBeNull();
    expect(parsed.language).toBe('en');
    expect(parsed.content?.fileIds).toEqual([]);
  });

  it.each([
    [
      'an account restriction that names content',
      { restrictionType: 'account_limited' },
      'content',
    ],
    ['a content restriction with no content', { content: undefined }, 'content'],
    ['a jury decision marked automated', { decisionAutomated: true }, 'decisionAutomated'],
    [
      'an automated decision marked not automated',
      { decisionBasis: 'automated' },
      'decisionAutomated',
    ],
    ['an authority decision with a jury appeal', { decisionBasis: 'authority' }, 'contest'],
    [
      'a contest url from a caller',
      { contest: { kind: 'jury_appeal', url: 'not a url' } },
      'contest',
    ],
    ['an illegal ground with no law', { ground: { kind: 'illegal_content', code: 'x' } }, 'ground'],
    ['a lowercase country', { territorialScope: ['de'] }, 'territorialScope'],
    ['an unknown key', { extra: 1 }, ''],
  ])('refuses %s', (_name, patch, path) => {
    const result = statementOfReasonsCreateSchema.safeParse({ ...valid, ...patch });
    expect(result.success).toBe(false);
    if (!result.success && path) {
      expect(result.error.issues.some((issue) => String(issue.path[0]) === path)).toBe(true);
    }
  });

  it('accepts an authority decision that points at redress before the authority', () => {
    expect(
      statementOfReasonsCreateSchema.safeParse({
        ...valid,
        decisionBasis: 'authority',
        trigger: 'authority_order',
        ground: { kind: 'illegal_content', code: 'authority.dsa_art9', legal: 'Order 1' },
        contest: { kind: 'authority_redress' },
      }).success,
    ).toBe(true);
  });
});
