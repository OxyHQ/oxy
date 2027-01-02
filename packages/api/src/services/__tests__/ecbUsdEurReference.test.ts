import {
  parseEcbUsdEur,
  readUsdEurReference,
  resetUsdEurReferenceForTests,
} from '../ecbUsdEurReference.service';

/** The ECB's answer, trimmed to the columns the parser reads and the quoted title it ignores. */
const csv = (day: string, value: string, status = 'A') =>
  [
    'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE',
    `EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,${day},${value},${status},"ECB reference exchange rate, US dollar/Euro, 2.15 pm (C.E.T.)"`,
    '',
  ].join('\r\n');

const answer = (body: string, ok = true) =>
  jest.fn(async () => ({ ok, status: ok ? 200 : 503, text: async () => body }) as Response);

const DAY = Date.parse('2027-01-02T12:00:00.000Z');

beforeEach(() => resetUsdEurReferenceForTests());

describe('the ECB USD/EUR reference', () => {
  it('reads the one observation, good for four days from the day the ECB fixed it', () => {
    expect(parseEcbUsdEur(csv('2026-12-31', '1.0585'))).toMatchObject({
      usdPerEur: '1.0585',
      observedAt: '2026-12-31T00:00:00.000Z',
      expiresAt: '2027-01-04T00:00:00.000Z',
    });
  });

  it('refuses anything that is not exactly that series', () => {
    expect(parseEcbUsdEur(csv('2026-12-31', '1.0585', 'E'))).toBeNull();
    expect(parseEcbUsdEur(csv('2026-12-31', '0'))).toBeNull();
    expect(parseEcbUsdEur(csv('2026-12-31', '42'))).toBeNull();
    expect(parseEcbUsdEur(csv('31/12/2026', '1.05'))).toBeNull();
    expect(parseEcbUsdEur('not,csv')).toBeNull();
  });

  it('serves it from memory for an hour: one ECB request for many readers', async () => {
    const fetcher = answer(csv('2026-12-31', '1.0585'));
    await readUsdEurReference(DAY, fetcher);
    await readUsdEurReference(DAY + 60_000, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps serving the last observation while the ECB is down, and none past four days', async () => {
    await readUsdEurReference(DAY, answer(csv('2026-12-31', '1.0585')));
    const down = answer('', false);
    // A weekend or holiday with the ECB failing: still the last fixing.
    expect((await readUsdEurReference(DAY + 2 * 3_600_000, down))?.usdPerEur).toBe('1.0585');
    // Past the window there is no reference: the price is unavailable, never a guess.
    const later = Date.parse('2027-01-05T09:00:00.000Z');
    expect(await readUsdEurReference(later, down)).toBeNull();
  });

  it('has nothing to serve when the ECB has never answered', async () => {
    expect(await readUsdEurReference(DAY, answer('', false))).toBeNull();
  });
});
