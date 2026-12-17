import type { AuthorityEntry } from '../../../config/authorityRegistry';
import { AUTHORITY_SEED } from '../../../config/authoritySeed';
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

/** A seeded coordinator as the registry service reads its row: its listed site, flagged as on the Commission's list. */
function seeded(country: string): AuthorityEntry {
  const entry = AUTHORITY_SEED.find((candidate) => candidate.country === country);
  if (!entry) throw new Error(`no seeded coordinator for ${country}`);
  return {
    id: entry.id,
    name: entry.name,
    memberState: entry.country,
    kind: entry.kind,
    contactUrl: entry.contactUrl,
    callbackConfirmedAt: null,
    emailDomains: entry.allowedEmailDomains,
    websiteDomain: entry.websiteDomain,
    listedHosts: entry.listedHosts,
    commissionListed: true,
    orderKinds: [...entry.orderKinds],
  };
}
const cnmc = seeded('ES');
const arcom = seeded('FR');
const germany = seeded('DE');
const luxembourg = seeded('LU');
const slovakia = seeded('SK');
const belgium = seeded('BE');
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

  describe('the coordinator’s own domain (Legal’s rule: the listed site or a subdomain of it, nothing wider)', () => {
    it.each([
      ['cnmc.es', cnmc],
      ['mail.cnmc.es', cnmc],
      ['a.b.cnmc.es', cnmc],
      ['arcom.fr', arcom],
      ['dsc.bund.de', germany],
      ['mail.dsc.bund.de', germany],
      ['concurrence.public.lu', luxembourg],
      ['dsa-slovensko.sk', slovakia],
      ['ibpt.be', belgium],
      ['bipt.be', belgium],
      ['sub.bipt.be', belgium],
      ['mail.ibpt.be', belgium],
    ])('accepts %s', (domain, coordinator) => {
      expect(senderDomainIsOfficial(domain, coordinator)).toBe(true);
      expect(domainMatchesAuthority(domain, coordinator)).toBe(true);
      expect(
        evaluateVerification({
          senderEmail: `officer@${domain}`,
          authority: coordinator,
          eidasSignatureValid: false,
          callbackConfirmedAt: called,
        }),
      ).toMatchObject({ status: 'verified', verified: true });
    });

    it.each([
      ['cnmc-es.com', cnmc],
      ['cnmc.es.evil.com', cnmc],
      ['arcom.fr.example.org', arcom],
      ['cmnc.es', cnmc],
      ['notcnmc.es', cnmc],
      ['cnmc.com', cnmc],
      ['cnmc.es.', cnmc],
      ['bipt.be.evil.com', belgium],
      ['notbipt.be', belgium],
      ['ibpt-be.com', belgium],
      ['bipt.com', belgium],
      ['bipt.be', cnmc],
      ['bipt.be', germany],
      ['ibpt.be', arcom],
    ])('refuses the lookalike %s', (domain, coordinator) => {
      expect(senderDomainIsOfficial(domain, coordinator)).toBe(false);
      expect(domainMatchesAuthority(domain, coordinator)).toBe(false);
      expect(
        evaluateVerification({
          senderEmail: `officer@${domain}`,
          authority: coordinator,
          eidasSignatureValid: false,
          callbackConfirmedAt: called,
        }),
      ).toMatchObject({ verified: false, senderDomainMatchesAuthority: false });
    });

    it('refuses a parent domain of the listed site, even one on the government suffix list', () => {
      // `bund.de` is a government suffix, so it is "official", but it is not the DSC's listed site (`dsc.bund.de`):
      // it does not match the authority, and the order is not verified even with the callback.
      expect(senderDomainIsOfficial('bund.de', germany)).toBe(true);
      expect(domainMatchesAuthority('bund.de', germany)).toBe(false);
      expect(
        evaluateVerification({
          senderEmail: 'officer@bund.de',
          authority: germany,
          eidasSignatureValid: false,
          callbackConfirmedAt: called,
        }),
      ).toMatchObject({
        status: 'callback_confirmed',
        senderDomainOfficial: true,
        senderDomainMatchesAuthority: false,
        verified: false,
      });
      // The same for Luxembourg's `public.lu`, a parent of the listed `concurrence.public.lu`.
      expect(domainMatchesAuthority('public.lu', luxembourg)).toBe(false);
    });

    it.each([
      ['bnetza.de', germany],
      ['concurrence.lu', luxembourg],
      ['rpms.sk', slovakia],
    ])(
      'no longer counts the removed override %s as the coordinator’s own domain',
      (domain, coordinator) => {
        expect(senderDomainIsOfficial(domain, coordinator)).toBe(false);
        expect(domainMatchesAuthority(domain, coordinator)).toBe(false);
        expect(
          evaluateVerification({
            senderEmail: `officer@${domain}`,
            authority: coordinator,
            eidasSignatureValid: false,
            callbackConfirmedAt: called,
          }),
        ).toMatchObject({ verified: false });
      },
    );

    it('leaves a non-matching sender pending: not verified, with or without the callback', () => {
      for (const callbackConfirmedAt of [null, called]) {
        const outcome = evaluateVerification({
          senderEmail: 'officer@gmail.example',
          authority: cnmc,
          eidasSignatureValid: false,
          callbackConfirmedAt,
        });
        expect(outcome.verified).toBe(false);
        expect(outcome.senderDomainOfficial).toBe(false);
        expect(outcome.status).toBe(callbackConfirmedAt ? 'callback_confirmed' : 'unverified');
      }
    });

    it('counts a coordinator’s own domain only for one on the Commission’s list', () => {
      expect(senderDomainIsOfficial('cnmc.es', { ...cnmc, commissionListed: false })).toBe(false);
      expect(senderDomainIsOfficial('cnmc.es', { ...cnmc, commissionListed: undefined })).toBe(
        false,
      );
      expect(senderDomainIsOfficial('cnmc.es', { ...cnmc, listedHosts: undefined })).toBe(false);
      expect(senderDomainIsOfficial('cnmc.es', { ...cnmc, kind: 'administrative' })).toBe(false);
      expect(senderDomainIsOfficial('cnmc.es', null)).toBe(false);
      // The domain on `emailDomains` alone does not make a domain official.
      expect(senderDomainIsOfficial('cnmc.es', { ...ministry, emailDomains: ['cnmc.es'] })).toBe(
        false,
      );
      expect(isOfficialGovernmentDomain('cnmc.es')).toBe(false);
    });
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
