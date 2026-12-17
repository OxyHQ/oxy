/**
 * Seeding the authority registry against a REAL Postgres: an idempotent upsert that grants nothing.
 */

import { eq } from '@oxy.so/db/drizzle';
import { AUTHORITY_SEED } from '../../../config/authoritySeed';
import { closePostgres, connectPostgres, getDb } from '../../../config/postgres';
import { authorities } from '../../../db/schema';
import {
  loadAuthorityRegistry,
  loadIntakeRegistry,
  seedAuthorityRegistry,
} from '../authorityRegistry.service';
import { domainMatchesAuthority, senderDomainIsOfficial } from '../authorityVerification';

jest.setTimeout(60_000);

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('the authority registry seed', () => {
  it('writes the 26 coordinators, again and again, to the same rows', async () => {
    await seedAuthorityRegistry();
    const first = await getDb().select().from(authorities);
    await seedAuthorityRegistry();
    const second = await getDb().select().from(authorities);
    const seeded = second.filter((row) => row.id.startsWith('dsc-'));
    expect(seeded).toHaveLength(26);
    expect(second).toHaveLength(first.length);

    const [spain] = second.filter((row) => row.id === 'dsc-es');
    expect(spain).toMatchObject({
      country: 'ES',
      name: 'Comisión Nacional de los Mercados y la Competencia',
      websiteDomain: 'cnmc.es',
      allowedEmailDomains: ['cnmc.es'],
      kind: 'dsc',
      status: 'registered',
      orderKinds: ['illegal_content'],
      sourceUrl: 'https://digital-strategy.ec.europa.eu/en/policies/dsa-dscs',
    });
    expect(spain.sourceFetchedAt?.toISOString().slice(0, 10)).toBe('2026-12-17');
    expect(second.some((row) => row.country === 'PL')).toBe(false);
    expect(seeded.map((row) => row.id).sort()).toEqual(
      AUTHORITY_SEED.map((entry) => entry.id).sort(),
    );
  });

  it('brings a row back to the seed and leaves a recorded callback alone', async () => {
    await seedAuthorityRegistry();
    const confirmedAt = new Date('2026-12-17T10:00:00Z');
    await getDb()
      .update(authorities)
      .set({
        name: 'tampered',
        allowedEmailDomains: ['elsewhere.example'],
        callbackConfirmedAt: confirmedAt,
      })
      .where(eq(authorities.id, 'dsc-at'));
    await seedAuthorityRegistry();
    const [row] = await getDb().select().from(authorities).where(eq(authorities.id, 'dsc-at'));
    expect(row.name).toBe('Kommunikationsbehörde Austria');
    expect(row.allowedEmailDomains).toEqual(['rtr.at']);
    expect(row.callbackConfirmedAt?.toISOString()).toBe(confirmedAt.toISOString());
  });

  it('brings rows written by the earlier seed back to the listed hosts, keeping the recorded callback', async () => {
    await seedAuthorityRegistry();
    const confirmedAt = new Date('2026-12-17T11:00:00Z');
    // What the first seed wrote: DE, LU and SK widened with reviewed domains; DE had a callback recorded.
    await getDb()
      .update(authorities)
      .set({ allowedEmailDomains: ['bnetza.de', 'bund.de'], callbackConfirmedAt: confirmedAt })
      .where(eq(authorities.id, 'dsc-de'));
    await getDb()
      .update(authorities)
      .set({ allowedEmailDomains: ['public.lu', 'concurrence.lu'] })
      .where(eq(authorities.id, 'dsc-lu'));
    await getDb()
      .update(authorities)
      .set({ allowedEmailDomains: ['rpms.sk'] })
      .where(eq(authorities.id, 'dsc-sk'));
    // Belgium as the previous seed wrote it: one of the two listed hosts.
    await getDb()
      .update(authorities)
      .set({ allowedEmailDomains: ['ibpt.be'] })
      .where(eq(authorities.id, 'dsc-be'));

    await seedAuthorityRegistry();

    const rows = await getDb().select().from(authorities);
    const domains = (id: string) => rows.find((row) => row.id === id)?.allowedEmailDomains;
    expect(domains('dsc-de')).toEqual(['dsc.bund.de']);
    expect(domains('dsc-lu')).toEqual(['concurrence.public.lu']);
    expect(domains('dsc-sk')).toEqual(['dsa-slovensko.sk']);
    expect(domains('dsc-be')).toEqual(['ibpt.be', 'bipt.be']);
    expect(rows.find((row) => row.id === 'dsc-de')?.callbackConfirmedAt?.toISOString()).toBe(
      confirmedAt.toISOString(),
    );
    await getDb()
      .update(authorities)
      .set({ callbackConfirmedAt: null })
      .where(eq(authorities.id, 'dsc-de'));

    // As the intake reads them: the listed site is the coordinator's own official domain, nothing else.
    const registry = await loadAuthorityRegistry();
    const germany = registry.find((entry) => entry.id === 'dsc-de');
    expect(germany).toMatchObject({
      websiteDomain: 'dsc.bund.de',
      commissionListed: true,
      emailDomains: ['dsc.bund.de'],
    });
    if (!germany) throw new Error('dsc-de is not in the registry');
    expect(germany.listedHosts).toEqual(['dsc.bund.de']);
    expect(senderDomainIsOfficial('dsc.bund.de', germany)).toBe(true);
    expect(senderDomainIsOfficial('bnetza.de', germany)).toBe(false);
    expect(domainMatchesAuthority('bund.de', germany)).toBe(false);
    const belgium = registry.find((entry) => entry.id === 'dsc-be');
    if (!belgium) throw new Error('dsc-be is not in the registry');
    expect(belgium).toMatchObject({
      websiteDomain: 'ibpt.be',
      listedHosts: ['ibpt.be', 'bipt.be'],
    });
    expect(senderDomainIsOfficial('sub.bipt.be', belgium)).toBe(true);
    expect(senderDomainIsOfficial('bipt.be', germany)).toBe(false);
  });

  it('grants nothing by itself: only an authority with a callback may send an order', async () => {
    await seedAuthorityRegistry();
    await getDb().update(authorities).set({ callbackConfirmedAt: null });
    expect(await loadIntakeRegistry()).toEqual([]);
    expect((await loadAuthorityRegistry()).length).toBeGreaterThanOrEqual(26);
    await getDb()
      .update(authorities)
      .set({ callbackConfirmedAt: new Date() })
      .where(eq(authorities.id, 'dsc-es'));
    expect((await loadIntakeRegistry()).map((entry) => entry.id)).toEqual(['dsc-es']);
    await getDb().update(authorities).set({ callbackConfirmedAt: null });
  });

  it('refuses a domain written in capitals and an unknown order kind', async () => {
    await expect(
      getDb()
        .insert(authorities)
        .values({
          id: 'bad-1',
          country: 'ES',
          name: 'x',
          englishName: 'x',
          contactUrl: 'https://x.example',
          websiteDomain: 'x.example',
          allowedEmailDomains: ['X.Example'],
          kind: 'court',
          orderKinds: ['illegal_content'],
        }),
    ).rejects.toThrow();
    await expect(
      getDb()
        .insert(authorities)
        .values({
          id: 'bad-2',
          country: 'ES',
          name: 'x',
          englishName: 'x',
          contactUrl: 'https://x.example',
          websiteDomain: 'x.example',
          allowedEmailDomains: ['x.example'],
          kind: 'court',
          orderKinds: ['everything'],
        }),
    ).rejects.toThrow();
  });
});
