import {
  AUTHORITY_SEED,
  AUTHORITY_SEED_FETCHED_AT,
  AUTHORITY_SEED_SOURCE_URL,
} from '../authoritySeed';
import { findAuthorityForEmail, siteDomainOf, type AuthorityEntry } from '../authorityRegistry';

const byCountry = (country: string) => AUTHORITY_SEED.find((entry) => entry.country === country);

describe('the seeded Digital Services Coordinators', () => {
  it('are the 26 the Commission names, with Poland (no coordinator named) absent', () => {
    expect(AUTHORITY_SEED).toHaveLength(26);
    expect(byCountry('PL')).toBeUndefined();
    expect(new Set(AUTHORITY_SEED.map((entry) => entry.country)).size).toBe(26);
    expect(new Set(AUTHORITY_SEED.map((entry) => entry.id)).size).toBe(26);
    expect(AUTHORITY_SEED_SOURCE_URL).toBe(
      'https://digital-strategy.ec.europa.eu/en/policies/dsa-dscs',
    );
    expect(AUTHORITY_SEED_FETCHED_AT.toISOString().slice(0, 10)).toBe('2026-12-17');
  });

  it('are all coordinators, every field filled, the contact an https page on the listed site', () => {
    for (const entry of AUTHORITY_SEED) {
      expect(entry.kind).toBe('dsc');
      expect(entry.country).toMatch(/^[A-Z]{2}$/);
      expect(entry.id).toBe(`dsc-${entry.country.toLowerCase()}`);
      expect(entry.name.length).toBeGreaterThan(2);
      expect(entry.englishName.length).toBeGreaterThan(2);
      const contact = new URL(entry.contactUrl);
      expect(contact.protocol).toBe('https:');
      expect(contact.hostname.replace(/^www\./, '')).toBe(entry.websiteDomain);
    }
  });

  /** The site host the Commission's page lists for each coordinator (read 2026-12-16 and 2026-12-17). */
  const LISTED_HOSTS: Readonly<Record<string, readonly string[]>> = {
    AT: ['rtr.at'],
    BE: ['ibpt.be', 'bipt.be'],
    BG: ['crc.bg'],
    HR: ['hakom.hr'],
    CY: ['crta.org.cy'],
    CZ: ['ctu.gov.cz'],
    DK: ['digst.dk'],
    EE: ['ttja.ee'],
    FI: ['traficom.fi'],
    FR: ['arcom.fr'],
    DE: ['dsc.bund.de'],
    GR: ['eett.gr'],
    HU: ['nmhh.hu'],
    IE: ['cnam.ie'],
    IT: ['agcom.it'],
    LV: ['ptac.gov.lv'],
    LT: ['rrt.lt'],
    LU: ['concurrence.public.lu'],
    MT: ['mca.org.mt'],
    NL: ['acm.nl'],
    PT: ['anacom.pt'],
    RO: ['ancom.ro'],
    SK: ['dsa-slovensko.sk'],
    SI: ['akos-rs.si'],
    ES: ['cnmc.es'],
    SE: ['pts.se'],
  };

  it('allow exactly the host(s) the Commission lists for each coordinator, with no override and nothing invented', () => {
    expect(Object.keys(LISTED_HOSTS)).toHaveLength(26);
    expect(AUTHORITY_SEED).toHaveLength(26);
    for (const entry of AUTHORITY_SEED) {
      const listed = LISTED_HOSTS[entry.country];
      expect(listed).toBeDefined();
      expect(entry.listedHosts).toEqual(listed);
      expect(entry.allowedEmailDomains).toEqual(listed);
      // The primary host is the contact URL's, and comes first.
      expect(entry.websiteDomain).toBe(listed?.[0]);
      expect(entry.websiteDomain).toBe(siteDomainOf(entry.contactUrl));
      for (const domain of entry.allowedEmailDomains) expect(domain).toBe(domain.toLowerCase());
    }
    // Belgium is the one coordinator the Commission lists on two hosts; the other 25 have exactly their one.
    expect(byCountry('BE')?.allowedEmailDomains).toEqual(['ibpt.be', 'bipt.be']);
    expect(byCountry('BE')?.websiteDomain).toBe('ibpt.be');
    expect(
      AUTHORITY_SEED.filter((entry) => entry.country !== 'BE').every(
        (entry) =>
          entry.allowedEmailDomains.length === 1 &&
          entry.allowedEmailDomains[0] === entry.websiteDomain,
      ),
    ).toBe(true);
    // The three that used to be widened are the listed host and nothing else.
    expect(byCountry('DE')?.allowedEmailDomains).toEqual(['dsc.bund.de']);
    expect(byCountry('LU')?.allowedEmailDomains).toEqual(['concurrence.public.lu']);
    expect(byCountry('SK')?.allowedEmailDomains).toEqual(['dsa-slovensko.sk']);
    const everyAllowed = AUTHORITY_SEED.flatMap((entry) => [...entry.allowedEmailDomains]);
    for (const dropped of ['bnetza.de', 'bund.de', 'public.lu', 'concurrence.lu', 'rpms.sk']) {
      expect(everyAllowed).not.toContain(dropped);
    }
  });

  it('name Spain’s coordinator as the CNMC, and keep art. 10 off for every one of them', () => {
    expect(byCountry('ES')).toMatchObject({
      allowedEmailDomains: ['cnmc.es'],
      websiteDomain: 'cnmc.es',
    });
    for (const entry of AUTHORITY_SEED) expect(entry.orderKinds).toEqual(['illegal_content']);
  });

  it('match an officer’s mailbox on the authority’s domain and no lookalike', () => {
    const registry: AuthorityEntry[] = AUTHORITY_SEED.map((entry) => ({
      id: entry.id,
      name: entry.name,
      memberState: entry.country,
      kind: entry.kind,
      emailDomains: entry.allowedEmailDomains,
      orderKinds: entry.orderKinds,
    }));
    expect(findAuthorityForEmail('officer@cnmc.es', registry)?.id).toBe('dsc-es');
    expect(findAuthorityForEmail('officer@ibpt.be', registry)?.id).toBe('dsc-be');
    expect(findAuthorityForEmail('officer@sub.bipt.be', registry)?.id).toBe('dsc-be');
    expect(findAuthorityForEmail('officer@mail.cnmc.es', registry)?.id).toBe('dsc-es');
    expect(findAuthorityForEmail('officer@dsc.bund.de', registry)?.id).toBe('dsc-de');
    expect(findAuthorityForEmail('officer@concurrence.public.lu', registry)?.id).toBe('dsc-lu');
    expect(findAuthorityForEmail('officer@dsa-slovensko.sk', registry)?.id).toBe('dsc-sk');
    // Not the listed host, so not the coordinator's: a parent domain, and the domains that used to be added.
    for (const email of [
      'officer@bund.de',
      'officer@bnetza.de',
      'officer@public.lu',
      'officer@concurrence.lu',
      'officer@rpms.sk',
      'officer@notbipt.be',
      'officer@bipt.be.evil.com',
      'officer@bipt.com',
    ]) {
      expect(findAuthorityForEmail(email, registry)).toBeNull();
    }
    expect(findAuthorityForEmail('officer@notcnmc.es', registry)).toBeNull();
    expect(findAuthorityForEmail('officer@cnmc.es.evil.test', registry)).toBeNull();
  });
});
