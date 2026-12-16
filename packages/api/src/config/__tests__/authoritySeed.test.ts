import {
  AUTHORITY_SEED,
  AUTHORITY_SEED_FETCHED_AT,
  AUTHORITY_SEED_SOURCE_URL,
} from '../authoritySeed';
import { findAuthorityForEmail, type AuthorityEntry } from '../authorityRegistry';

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
    expect(AUTHORITY_SEED_FETCHED_AT.toISOString().slice(0, 10)).toBe('2026-12-16');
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

  it('allow the listed site’s domain and nothing invented, but for the three reviewed overrides', () => {
    const overridden = new Set(['DE', 'LU', 'SK']);
    for (const entry of AUTHORITY_SEED) {
      if (overridden.has(entry.country)) continue;
      expect(entry.allowedEmailDomains).toEqual([entry.websiteDomain]);
    }
    expect(byCountry('DE')?.allowedEmailDomains).toEqual(['bnetza.de', 'bund.de']);
    expect(byCountry('LU')?.allowedEmailDomains).toEqual(['public.lu', 'concurrence.lu']);
    expect(byCountry('SK')?.allowedEmailDomains).toEqual(['rpms.sk']);
    // The microsite and the subdomain are kept as the Commission lists them.
    expect(byCountry('SK')?.websiteDomain).toBe('dsa-slovensko.sk');
    expect(byCountry('SK')?.contactUrl).toBe('https://www.dsa-slovensko.sk');
    expect(byCountry('DE')?.websiteDomain).toBe('dsc.bund.de');
    for (const entry of AUTHORITY_SEED) {
      for (const domain of entry.allowedEmailDomains) expect(domain).toBe(domain.toLowerCase());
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
    expect(findAuthorityForEmail('officer@dsc.bund.de', registry)?.id).toBe('dsc-de');
    expect(findAuthorityForEmail('officer@bnetza.de', registry)?.id).toBe('dsc-de');
    expect(findAuthorityForEmail('officer@rpms.sk', registry)?.id).toBe('dsc-sk');
    expect(findAuthorityForEmail('officer@concurrence.public.lu', registry)?.id).toBe('dsc-lu');
    expect(findAuthorityForEmail('officer@dsa-slovensko.sk', registry)).toBeNull();
    expect(findAuthorityForEmail('officer@notcnmc.es', registry)).toBeNull();
    expect(findAuthorityForEmail('officer@cnmc.es.evil.test', registry)).toBeNull();
  });
});
