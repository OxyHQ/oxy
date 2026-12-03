/**
 * Which stored countries count as inside the EEA for CrowdSource's region gate
 * (`outsideEea`, CrowdSource `docs/reputation/activation.md`).
 *
 * Inside: the EU 27, Iceland, Liechtenstein and Norway, plus the ISO codes of
 * the parts of EU member states that have their own (the French outermost
 * regions and Åland). The United Kingdom and Switzerland are outside. This is
 * not `euVatArea.ts`: the VAT area answers a tax question and differs.
 */
const EEA_COUNTRIES: ReadonlySet<string> = new Set(
  [
    'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE',
    'IS LI NO',
    'AX GF GP MF MQ RE YT',
  ]
    .join(' ')
    .split(' '),
);

/** ISO 3166-1 alpha-2, as assigned. */
const ISO_COUNTRIES: ReadonlySet<string> = new Set(
  (
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ ' +
    'BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM ' +
    'DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS ' +
    'GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN ' +
    'KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ ' +
    'MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM ' +
    'PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV ' +
    'SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI ' +
    'VN VU WF WS YE YT ZA ZM ZW'
  ).split(' '),
);

/** Where one stored country value puts a person. */
export type Region = 'inside' | 'outside' | 'unknown';

/**
 * Classify one stored country. `null` means no country was stored at all.
 * Anything that is not an assigned ISO code (a country name without a code, a
 * made-up value) is `unknown`, never `outside`.
 */
export function eeaRegionOf(code: string | null, name?: string | null): Region | null {
  const normalized = code?.trim().toUpperCase() ?? '';
  if (!normalized) return name?.trim() ? 'unknown' : null;
  if (EEA_COUNTRIES.has(normalized)) return 'inside';
  return ISO_COUNTRIES.has(normalized) ? 'outside' : 'unknown';
}
