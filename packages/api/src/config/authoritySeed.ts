/**
 * The European Commission's list of Digital Services Coordinators, as seeded into `authorities`
 * (docs/moderation/legal-flows-design.md §2.1).
 *
 * Source: https://digital-strategy.ec.europa.eu/en/policies/dsa-dscs, read on 2026-12-16 and read again
 * on 2026-12-17 (every site below matched; the `source_fetched_at` it stores is the second reading). The page gives each coordinator's NAME and WEBSITE, not its
 * email domains, so none is invented.
 *
 * THE DOMAIN RULE (decided by Legal, Legan): a coordinator's mailbox domain is accepted ONLY when it is
 * the exact host of the site the Commission lists for it (without a leading `www.`) or a subdomain of
 * that host. So `allowedEmailDomains` is exactly the listed host(s) (one, but for Belgium) for every row, and
 * `services/legalModeration/authorityVerification.ts` counts a coordinator's own domain as official on
 * that same host alone. There is no override, no parent domain (`bund.de` for `dsc.bund.de`, `public.lu`
 * for `concurrence.public.lu`), no registrable-domain widening and no fuzzy match. A mailbox on some
 * other domain the authority also uses (for example `bnetza.de`, `concurrence.lu`, `rpms.sk`) is not
 * accepted here: it stays `pending_verification` until the Commission's list names that site.
 *
 * Belgium: the page links four pages for the coordinator, `ibpt.be` (French) and three `bipt.be`
 * language variants (Dutch, German, English), and lists both as the Institute's site. Legal decided that
 * BOTH count under the rule above, so Belgium has two listed hosts, `ibpt.be` and `bipt.be`; `ibpt.be`
 * stays the primary `websiteDomain` (the contact URL's host). No other country has more than one.
 *
 * Poland is listed on the page with no coordinator named, so NOTHING is seeded for PL. It is added
 * the day the Commission names one.
 *
 * A seeded row grants nothing by itself: an authority sends orders only after a callback through
 * the contact page below was recorded (`authorities.callback_confirmed_at`, see
 * `services/legalModeration/authorityVerification.ts`), and art. 10 is OFF for every seeded
 * coordinator (`orderKinds`), pending a decision of the owner. The boot upsert brings an existing row
 * back to these values and never touches the recorded callback.
 */

import type { AuthorityKind, AuthorityOrderKind } from '@oxy.so/contracts';

export const AUTHORITY_SEED_SOURCE_URL =
  'https://digital-strategy.ec.europa.eu/en/policies/dsa-dscs';
export const AUTHORITY_SEED_FETCHED_AT = new Date('2026-12-17T00:00:00Z');

export interface AuthoritySeedEntry {
  id: string;
  country: string;
  name: string;
  englishName: string;
  contactUrl: string;
  /** The host of the Commission's page for the coordinator (its site), as listed: the primary one. */
  websiteDomain: string;
  /** Every host the Commission lists as the coordinator's site (the primary first). Almost always one. */
  listedHosts: readonly string[];
  allowedEmailDomains: readonly string[];
  kind: AuthorityKind;
  orderKinds: readonly AuthorityOrderKind[];
}

/** What the Commission's page lists. */
interface Listed {
  country: string;
  name: string;
  englishName: string;
  contactUrl: string;
  siteHost: string;
  /** Further hosts the page lists as the same coordinator's site. */
  alsoListed?: readonly string[];
}

const LISTED: readonly Listed[] = [
  {
    country: 'AT',
    name: 'Kommunikationsbehörde Austria',
    englishName: 'Austria Communications Authority',
    contactUrl: 'https://www.rtr.at/medien/was_wir_tun/DigitaleDienste/DSA/DSA.de.html',
    siteHost: 'rtr.at',
  },
  {
    country: 'IT',
    name: 'Autorità per le Garanzie nelle Comunicazioni',
    englishName: 'Authority for Communications Guarantees',
    contactUrl: 'https://www.agcom.it',
    siteHost: 'agcom.it',
  },
  {
    country: 'BE',
    name: 'Institut belge des services postaux et des télécommunications',
    englishName: 'Belgian Institute for Postal Services and Telecommunications',
    contactUrl: 'https://www.ibpt.be/operateurs/le-digital-services-act',
    siteHost: 'ibpt.be',
    // The Dutch, German and English links on the Commission's page are on bipt.be.
    alsoListed: ['bipt.be'],
  },
  {
    country: 'LV',
    name: 'Patērētāju tiesību aizsardzības centrs',
    englishName: 'Consumer Rights Protection Centre',
    contactUrl: 'https://www.ptac.gov.lv',
    siteHost: 'ptac.gov.lv',
  },
  {
    country: 'BG',
    name: 'Комисия за регулиране на съобщенията',
    englishName: 'Communications Regulation Commission',
    contactUrl: 'https://crc.bg',
    siteHost: 'crc.bg',
  },
  {
    country: 'LT',
    name: 'Lietuvos Respublikos ryšių reguliavimo tarnyba (RRT)',
    englishName: 'Communications Regulatory Authority (RRT)',
    contactUrl: 'https://www.rrt.lt/skaitmeniniu-paslaugu-aktas',
    siteHost: 'rrt.lt',
  },
  {
    country: 'HR',
    name: 'Hrvatska regulatorna agencija za mrežne djelatnosti (HAKOM)',
    englishName: 'Croatian Regulatory Authority for Network Industries (HAKOM)',
    contactUrl:
      'https://www.hakom.hr/hr/odluka-o-imenovanju-hakom-a-koordinatorom-za-digitalne-usluge-republike-hrvatske/11630',
    siteHost: 'hakom.hr',
  },
  {
    country: 'LU',
    name: 'Autorité de la concurrence',
    englishName: 'Competition Authority',
    contactUrl: 'https://concurrence.public.lu/fr/actualites/2023/09-11-dsa.html',
    siteHost: 'concurrence.public.lu',
  },
  {
    country: 'CY',
    name: 'ΑΡΧΗ ΡΑΔΙΟΤΗΛΕΟΡΑΣΗΣ & ΨΗΦΙΑΚΩΝ ΥΠΗΡΕΣΙΩΝ',
    englishName: 'Radiotelevision & Digital Services Authority',
    contactUrl: 'https://crta.org.cy',
    siteHost: 'crta.org.cy',
  },
  {
    country: 'MT',
    name: 'Malta Communications Authority (MCA)',
    englishName: 'Malta Communications Authority (MCA)',
    contactUrl: 'https://www.mca.org.mt/initiatives/dsa',
    siteHost: 'mca.org.mt',
  },
  {
    country: 'CZ',
    name: 'Český telekomunikační úřad',
    englishName: 'Czech Telecommunication Office',
    contactUrl: 'https://ctu.gov.cz/en/node/480716',
    siteHost: 'ctu.gov.cz',
  },
  {
    country: 'NL',
    name: 'Autoriteit Consument en Markt',
    englishName: 'Authority for Consumers and Markets',
    contactUrl:
      'https://www.acm.nl/nl/online-platforms/overzicht-wetten-en-regels-voor-online-platforms',
    siteHost: 'acm.nl',
  },
  {
    country: 'DK',
    name: 'Digitaliseringsstyrelsen',
    englishName: 'Agency for Digital Government',
    contactUrl: 'https://digst.dk/tilsyn/digitale-formidlingstjenester-dsa/',
    siteHost: 'digst.dk',
  },
  {
    country: 'EE',
    name: 'Tarbijakaitse ja Tehnilise Järelevalve Amet (TTJA)',
    englishName: 'Consumer Protection and Technical Regulatory Authority (CPTRA)',
    contactUrl: 'https://www.ttja.ee/',
    siteHost: 'ttja.ee',
  },
  {
    country: 'PT',
    name: 'Autoridade Nacional de Comunicações (ANACOM)',
    englishName: 'National Communications Authority (ANACOM)',
    contactUrl: 'https://www.anacom.pt/',
    siteHost: 'anacom.pt',
  },
  {
    country: 'FI',
    name: 'Liikenne- ja viestintävirasto Traficom',
    englishName: 'Finnish Transport and Communications Agency (TRAFICOM)',
    contactUrl:
      'https://www.traficom.fi/fi/viestinta/datatalous-ja-digipalvelut/rakennamme-datatalouden-tulevaisuutta',
    siteHost: 'traficom.fi',
  },
  {
    country: 'RO',
    name: 'Autoritatea Naţională pentru Administrare şi Reglementare în Comunicaţii (ANCOM)',
    englishName: 'National Authority for Management and Regulation in Communications (ANCOM)',
    contactUrl: 'https://www.ancom.ro',
    siteHost: 'ancom.ro',
  },
  {
    country: 'FR',
    name: 'Autorité de régulation de la communication audiovisuelle et numérique (Arcom)',
    englishName: 'Regulatory Authority for Audiovisual and Digital Communication (Arcom)',
    contactUrl:
      'https://www.arcom.fr/actualites/5-informations-retenir-sur-le-reglement-sur-les-services-numeriques-rsn-ou-digital-services-act-dsa',
    siteHost: 'arcom.fr',
  },
  {
    country: 'SK',
    name: 'Rada pre mediálne služby',
    englishName: 'Council for Media Services',
    contactUrl: 'https://www.dsa-slovensko.sk',
    siteHost: 'dsa-slovensko.sk',
  },
  {
    country: 'DE',
    name: 'Bundesnetzagentur für Elektrizität, Gas, Telekommunikation, Post und Eisenbahnen (BNetzA)',
    englishName:
      'Federal Network Agency for Electricity, Gas, Telecommunications, Post and Railways (BNetzA)',
    contactUrl: 'https://www.dsc.bund.de/DSC/DE/_Home/start.html',
    siteHost: 'dsc.bund.de',
  },
  {
    country: 'SI',
    name: 'Agencija za komunikacijska omrežja in storitve Republike Slovenije (AKOS)',
    englishName:
      'Agency for Communication Networks and Services of the Republic of Slovenia (AKOS)',
    contactUrl: 'https://www.akos-rs.si/',
    siteHost: 'akos-rs.si',
  },
  {
    country: 'GR',
    name: 'Εθνική Επιτροπή Τηλεπικοινωνιών και Ταχυδρομείων (EETT)',
    englishName: 'Hellenic Telecommunications and Post Commission (EETT)',
    contactUrl: 'https://www.eett.gr/',
    siteHost: 'eett.gr',
  },
  {
    country: 'ES',
    name: 'Comisión Nacional de los Mercados y la Competencia',
    englishName: 'National Commission for Markets and Competition',
    contactUrl: 'https://www.cnmc.es',
    siteHost: 'cnmc.es',
  },
  {
    country: 'HU',
    name: 'Nemzeti Média és Hírközlési Hatóság',
    englishName: 'National Media and Infocommunications Authority',
    contactUrl: 'https://nmhh.hu',
    siteHost: 'nmhh.hu',
  },
  {
    country: 'SE',
    name: 'Post- och telestyrelsen',
    englishName: 'Post and Telecom Authority',
    contactUrl:
      'https://pts.se/internet-och-telefoni/dsa-forordningen---regler-om-digitala-tjanster-for-en-sakrare-onlinemiljo/',
    siteHost: 'pts.se',
  },
  {
    country: 'IE',
    name: 'Coimisiún na Meán',
    englishName: 'Media Commission',
    contactUrl: 'https://www.cnam.ie/online-safety',
    siteHost: 'cnam.ie',
  },
];

/** The seeded coordinators, in the order the Commission's page lists them. */
export const AUTHORITY_SEED: readonly AuthoritySeedEntry[] = LISTED.map((listed) => ({
  id: `dsc-${listed.country.toLowerCase()}`,
  country: listed.country,
  name: listed.name,
  englishName: listed.englishName,
  contactUrl: listed.contactUrl,
  websiteDomain: listed.siteHost,
  listedHosts: [listed.siteHost, ...(listed.alsoListed ?? [])],
  allowedEmailDomains: [listed.siteHost, ...(listed.alsoListed ?? [])],
  kind: 'dsc' as const,
  // Art. 10 (information about a recipient) stays off until the owner decides to answer it automatically.
  orderKinds: ['illegal_content'] as const,
}));
