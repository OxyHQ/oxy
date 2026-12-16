import type { AuthorityEntry } from '../../../config/authorityRegistry';
import {
  missingElementLines,
  missingOrderElements,
  type OrderContent,
} from '../authorityOrderElements';
import {
  OFFICIAL_GOVERNMENT_DOMAIN_SUFFIXES,
  domainMatchesAuthority,
  evaluateVerification,
  isOfficialGovernmentDomain,
  senderDomainIsOfficial,
  validateEidasSignature,
} from '../authorityVerification';

const cnmc: AuthorityEntry = {
  id: 'dsc-es',
  name: 'CNMC',
  memberState: 'ES',
  kind: 'dsc',
  contactUrl: 'https://www.cnmc.es',
  callbackConfirmedAt: null,
  emailDomains: ['cnmc.es'],
  orderKinds: ['illegal_content'],
};
const ministry: AuthorityEntry = {
  id: 'auth-es-justice',
  name: 'Ministerio',
  memberState: 'ES',
  kind: 'administrative',
  contactUrl: 'https://www.mjusticia.gob.es/contacto',
  callbackConfirmedAt: null,
  emailDomains: ['mjusticia.gob.es'],
  orderKinds: ['illegal_content'],
};
const called = new Date('2026-12-16T10:00:00Z');

describe('official government domains', () => {
  it.each([
    'mjusticia.gob.es',
    'interieur.gouv.fr',
    'whitehouse.gov',
    'cabinet-office.gov.uk',
    'ec.europa.eu',
    'dsc.bund.de',
    'bmj.gv.at',
    'justitie.gouv.lu',
    'gov.it',
    'ministero.gov.it',
  ])('counts %s', (domain) => {
    expect(isOfficialGovernmentDomain(domain)).toBe(true);
  });

  it.each([
    'gmail.com',
    'gob.es.evil.test',
    'notgov',
    'mygov.example',
    'agency.example',
    'gouv.fr.example',
    '',
  ])('does not count %s', (domain) => {
    expect(isOfficialGovernmentDomain(domain)).toBe(false);
  });

  it('keeps the suffix list a reviewed constant that names the spec’s examples', () => {
    for (const suffix of ['gob.es', 'gouv.fr', 'gov', 'gov.uk', 'europa.eu', 'bund.de', 'gv.at']) {
      expect(OFFICIAL_GOVERNMENT_DOMAIN_SUFFIXES).toContain(suffix);
    }
  });

  it('counts a listed coordinator’s own domain as official, and nobody else’s', () => {
    expect(isOfficialGovernmentDomain('cnmc.es')).toBe(false);
    expect(senderDomainIsOfficial('cnmc.es', cnmc)).toBe(true);
    expect(senderDomainIsOfficial('cnmc.es', null)).toBe(false);
    expect(senderDomainIsOfficial('cnmc.es', { ...ministry, emailDomains: ['cnmc.es'] })).toBe(
      false,
    );
    expect(domainMatchesAuthority('sub.cnmc.es', cnmc)).toBe(true);
    expect(domainMatchesAuthority('notcnmc.es', cnmc)).toBe(false);
  });
});

describe('verifying a sender', () => {
  it('is unverified for an authority Oxy does not know, even from a government domain', () => {
    const outcome = evaluateVerification({
      senderEmail: 'officer@mjusticia.gob.es',
      authority: null,
      eidasSignatureValid: false,
      callbackConfirmedAt: null,
    });
    expect(outcome).toMatchObject({
      status: 'unverified',
      senderDomainOfficial: true,
      senderDomainMatchesAuthority: false,
      verified: false,
    });
  });

  it('matches the email domain for a registered authority, but is not verified without the callback', () => {
    const outcome = evaluateVerification({
      senderEmail: 'officer@mjusticia.gob.es',
      authority: ministry,
      eidasSignatureValid: false,
      callbackConfirmedAt: null,
    });
    expect(outcome).toMatchObject({ status: 'email_domain_matched', verified: false });
  });

  it('is verified only with BOTH an established identity and the callback', () => {
    expect(
      evaluateVerification({
        senderEmail: 'officer@mjusticia.gob.es',
        authority: { ...ministry, callbackConfirmedAt: called },
        eidasSignatureValid: false,
        callbackConfirmedAt: called,
      }),
    ).toMatchObject({ status: 'verified', verified: true });
    // A callback on a domain that is not official: the callback alone is not an identity.
    const agency = { ...ministry, emailDomains: ['agency.example'] };
    expect(
      evaluateVerification({
        senderEmail: 'officer@agency.example',
        authority: agency,
        eidasSignatureValid: false,
        callbackConfirmedAt: called,
      }),
    ).toMatchObject({ status: 'callback_confirmed', senderDomainOfficial: false, verified: false });
  });

  it('never takes an email domain that is not the authority’s own, whatever the callback says', () => {
    const outcome = evaluateVerification({
      senderEmail: 'officer@other.gob.es',
      authority: ministry,
      eidasSignatureValid: false,
      callbackConfirmedAt: called,
    });
    expect(outcome).toMatchObject({ senderDomainMatchesAuthority: false, verified: false });
  });

  it('would take a valid eIDAS signature for an identity — and none is ever valid today', () => {
    expect(
      evaluateVerification({
        senderEmail: 'officer@agency.example',
        authority: { ...ministry, emailDomains: ['agency.example'] },
        eidasSignatureValid: true,
        callbackConfirmedAt: called,
      }),
    ).toMatchObject({ status: 'verified' });
    expect(
      evaluateVerification({
        senderEmail: 'officer@agency.example',
        authority: null,
        eidasSignatureValid: true,
        callbackConfirmedAt: null,
      }),
    ).toMatchObject({ status: 'eidas_signature_valid', verified: false });
    expect(validateEidasSignature({ anything: true })).toEqual({
      valid: false,
      reason: 'no_validator',
    });
  });

  it('is unverified without a mailbox', () => {
    expect(
      evaluateVerification({
        senderEmail: null,
        authority: null,
        eidasSignatureValid: false,
        callbackConfirmedAt: null,
      }),
    ).toMatchObject({ senderDomain: '', status: 'unverified' });
  });
});

describe('art. 9(2) and 10(2) elements', () => {
  const complete9: OrderContent = {
    kind: 'illegal_content',
    legalBasis: 'Article 510',
    reasons: 'Illegal.',
    territorialScope: ['ES'],
    redress: 'Appeal to the court.',
    targetsNamed: 1,
    targetsLocatable: 1,
    recipientNamed: false,
    recipientFound: false,
    informationRequested: null,
  };

  it('accepts a complete art. 9 order', () => {
    expect(missingOrderElements(complete9)).toEqual([]);
  });

  it('lists exactly what an art. 9 order lacks, in the statute’s order', () => {
    expect(
      missingOrderElements({
        ...complete9,
        legalBasis: ' ',
        reasons: null,
        territorialScope: [],
        redress: '',
        targetsNamed: 0,
        targetsLocatable: 0,
      }),
    ).toEqual([
      'legal_basis',
      'statement_of_reasons',
      'territorial_scope',
      'content_identification',
      'redress_information',
    ]);
    expect(missingOrderElements({ ...complete9, targetsNamed: 3, targetsLocatable: 0 })).toEqual([
      'content_identification',
    ]);
    expect(missingOrderElements({ ...complete9, targetsNamed: 3, targetsLocatable: 1 })).toEqual(
      [],
    );
  });

  it('wants of an art. 10 order the basis, the reasons, what is sought and who it is about', () => {
    const base: OrderContent = {
      ...complete9,
      kind: 'information',
      territorialScope: null,
      redress: null,
      targetsNamed: 0,
      targetsLocatable: 0,
    };
    expect(missingOrderElements(base)).toEqual(['information_sought', 'recipient_identification']);
    expect(
      missingOrderElements({
        ...base,
        informationRequested: 'Data',
        recipientNamed: true,
        recipientFound: false,
      }),
    ).toEqual(['recipient_identification']);
    expect(
      missingOrderElements({
        ...base,
        informationRequested: 'Data',
        recipientNamed: true,
        recipientFound: true,
      }),
    ).toEqual([]);
  });

  it('words each missing element for the reply', () => {
    const lines = missingElementLines(['legal_basis', 'territorial_scope']);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('legal basis');
    expect(lines[1]).toContain('territorial scope');
  });
});
