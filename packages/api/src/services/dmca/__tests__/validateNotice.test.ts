import { matchFirstPartyContentUrl } from '../../../config/firstPartyContentUrls';
import {
  missingElementLines,
  normalizeName,
  signatureMatchesName,
  validateCopyrightNotice,
  type NoticeToValidate,
} from '../validateNotice';

const complete: NoticeToValidate = {
  signature: 'Grace M. Hopper',
  claimantName: 'Grace Hopper',
  claimantEmail: 'grace@example.com',
  relationship: 'rights_holder',
  description: 'My photograph “Harbor at dawn”, first published in 2024.',
  originalWorkUrl: null,
  goodFaith: true,
  accurate: true,
  authorizedUnderPerjury: null,
  locatableUrls: 1,
  allRestoredAfterCounterNotice: false,
};

describe('validateCopyrightNotice', () => {
  it('accepts a complete notice, today’s form included (no separate authority statement)', () => {
    expect(validateCopyrightNotice(complete)).toEqual([]);
    expect(validateCopyrightNotice({ ...complete, authorizedUnderPerjury: true })).toEqual([]);
  });

  it('names every element that is missing, in the statute’s order', () => {
    expect(
      validateCopyrightNotice({
        locatableUrls: 0,
        allRestoredAfterCounterNotice: false,
      }),
    ).toEqual([
      'signature',
      'work_identification',
      'material_identification',
      'contact_information',
      'good_faith_statement',
      'accuracy_statement',
      'authority_statement',
    ]);
  });

  it.each([
    ['a signature that is not the claimant’s name', { signature: 'Somebody Else' }, 'signature'],
    ['a one-letter signature', { signature: 'G' }, 'signature'],
    [
      'a work described in too few words and no link',
      { description: 'my photo' },
      'work_identification',
    ],
    ['no locatable material', { locatableUrls: 0 }, 'material_identification'],
    ['an email that is not one', { claimantEmail: 'grace@' }, 'contact_information'],
    ['no good faith statement', { goodFaith: false }, 'good_faith_statement'],
    ['no accuracy statement', { accurate: false }, 'accuracy_statement'],
    ['a claimant who is neither owner nor agent', { relationship: 'other' }, 'authority_statement'],
    [
      'files already restored after a counter-notice',
      { allRestoredAfterCounterNotice: true },
      'prior_counter_notice',
    ],
  ] as const)('refuses %s', (_name, patch, code) => {
    expect(validateCopyrightNotice({ ...complete, ...patch })).toContain(code);
  });

  it('accepts a link to the original in place of a description', () => {
    expect(
      validateCopyrightNotice({
        ...complete,
        description: '',
        originalWorkUrl: 'https://example.com/original',
      }),
    ).toEqual([]);
    expect(
      validateCopyrightNotice({
        ...complete,
        description: '',
        originalWorkUrl: 'http://example.com/original',
      }),
    ).toContain('work_identification');
  });

  it('words the reply with the statute’s section for each missing element', () => {
    const lines = missingElementLines(['signature', 'material_identification']);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('512(c)(3)(A)(i)');
    expect(lines[1]).toContain('mention.org/p/');
  });
});

describe('signatures', () => {
  it('compares names without case, accents or punctuation', () => {
    expect(normalizeName('  José  Álvarez-Ruiz ')).toBe('jose alvarez ruiz');
    expect(signatureMatchesName('/s/ jose alvarez ruiz', 'José Álvarez-Ruiz')).toBe(true);
    expect(signatureMatchesName('Jose', 'José Álvarez-Ruiz')).toBe(true);
    expect(signatureMatchesName('Maria', 'José Álvarez-Ruiz')).toBe(false);
    expect(signatureMatchesName('x', 'x')).toBe(false);
  });
});

describe('first-party page URLs', () => {
  it.each([
    ['https://mention.org/p/abc123', { entityType: 'post', entityId: 'abc123' }],
    ['https://www.mention.earth/p/Post_9-x', { entityType: 'post', entityId: 'Post_9-x' }],
  ])('locates %s', (url, expected) => {
    expect(matchFirstPartyContentUrl(url)).toMatchObject(expected);
  });

  it.each([
    'http://mention.org/p/abc',
    'https://mention.org/p/abc/extra',
    'https://mention.org/u/someone',
    'https://evil.example/p/abc',
    'https://mention.org.evil.example/p/abc',
    'https://mention.org/p/a b',
    'not a url',
  ])('does not locate %s', (url) => {
    expect(matchFirstPartyContentUrl(url)).toBeNull();
  });
});
