/**
 * Whether Ethos scoring is on is CrowdSource's to say; Oxy asks and FAILS CLOSED.
 *
 * What matters here is every way the answer can be missing: each must read as
 * OFF, because off is the inert state: every gate allows and nothing moves.
 */

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
const readStatus = jest.fn();
jest.mock('../identitySignals/crowdSource', () => ({
  readCrowdSourceEthosStatus: (...args: unknown[]) => readStatus(...args),
}));
const derive = jest.fn();
jest.mock('../identitySignals/derive', () => ({
  deriveIdentitySignals: (...args: unknown[]) => derive(...args),
}));

import {
  ETHOS_STATUS_CACHE_MS,
  ETHOS_STATUS_FAILURE_CACHE_MS,
  ETHOS_STATUS_TIMEOUT_MS,
} from '../../utils/ethosThresholds.constants';
import {
  isEthosScoringEnabled,
  isEthosScoringEnabledFor,
  readEthosScoringStatus,
  resetEthosScoringCache,
} from '../ethosScoring.service';

const OUTSIDE = { residency: 'outside', outside: { outsideEea: true, linkedUserIds: [] } };
const UNKNOWN = { residency: 'unknown', outside: null, recheckAt: null };

beforeEach(() => {
  resetEthosScoringCache();
  readStatus.mockReset();
  derive.mockReset();
});

describe('isEthosScoringEnabled', () => {
  it('is on only when CrowdSource says active', async () => {
    readStatus.mockResolvedValue({ active: true, euEeaEnabled: false });
    await expect(isEthosScoringEnabled()).resolves.toBe(true);
    resetEthosScoringCache();
    readStatus.mockResolvedValue({ active: false, euEeaEnabled: false });
    await expect(isEthosScoringEnabled()).resolves.toBe(false);
  });

  it('asks with the timeout, so a stuck CrowdSource cannot hold a request', async () => {
    readStatus.mockResolvedValue({ active: false, euEeaEnabled: false });
    await isEthosScoringEnabled();
    expect(readStatus).toHaveBeenCalledWith(ETHOS_STATUS_TIMEOUT_MS);
  });

  describe('fails closed: every way of not knowing is OFF', () => {
    it.each([
      ['a network error', () => Promise.reject(new Error('ECONNREFUSED'))],
      [
        'a timeout',
        () => Promise.reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })),
      ],
      ['a 403', () => Promise.reject(Object.assign(new Error('forbidden'), { status: 403 }))],
      ['a 404', () => Promise.reject(Object.assign(new Error('not found'), { status: 404 }))],
      ['a 503', () => Promise.reject(Object.assign(new Error('unavailable'), { status: 503 }))],
      ['a body that does not parse', () => Promise.reject(new Error('not an Ethos status'))],
    ])('after %s', async (_name, fail) => {
      readStatus.mockImplementation(fail);
      await expect(isEthosScoringEnabled()).resolves.toBe(false);
      await expect(readEthosScoringStatus()).resolves.toEqual({
        active: false,
        euEeaEnabled: false,
      });
    });

    it('turns scoring off even when it was on a moment ago', async () => {
      let now = 1_000;
      readStatus.mockResolvedValueOnce({ active: true, euEeaEnabled: true });
      await expect(readEthosScoringStatus(() => now)).resolves.toMatchObject({ active: true });
      now += ETHOS_STATUS_CACHE_MS + 1;
      readStatus.mockRejectedValueOnce(new Error('down'));
      await expect(readEthosScoringStatus(() => now)).resolves.toEqual({
        active: false,
        euEeaEnabled: false,
      });
    });
  });

  describe('caching', () => {
    it('asks once a minute, however many ask', async () => {
      const now = 1_000;
      readStatus.mockResolvedValue({ active: true, euEeaEnabled: false });
      await Promise.all([1, 2, 3, 4, 5].map(() => readEthosScoringStatus(() => now)));
      await readEthosScoringStatus(() => now + ETHOS_STATUS_CACHE_MS - 1);
      expect(readStatus).toHaveBeenCalledTimes(1);
      await readEthosScoringStatus(() => now + ETHOS_STATUS_CACHE_MS + 1);
      expect(readStatus).toHaveBeenCalledTimes(2);
    });

    it('does not hammer CrowdSource while it is down, and tries again soon', async () => {
      const now = 1_000;
      readStatus.mockRejectedValue(new Error('down'));
      await readEthosScoringStatus(() => now);
      await readEthosScoringStatus(() => now + ETHOS_STATUS_FAILURE_CACHE_MS - 1);
      expect(readStatus).toHaveBeenCalledTimes(1);
      readStatus.mockResolvedValue({ active: true, euEeaEnabled: false });
      await expect(
        readEthosScoringStatus(() => now + ETHOS_STATUS_FAILURE_CACHE_MS + 1),
      ).resolves.toMatchObject({ active: true });
    });
  });
});

describe('isEthosScoringEnabledFor', () => {
  it('is off for everybody while scoring is off, and asks nothing about the person', async () => {
    readStatus.mockResolvedValue({ active: false, euEeaEnabled: true });
    await expect(isEthosScoringEnabledFor('u1')).resolves.toBe(false);
    expect(derive).not.toHaveBeenCalled();
  });

  it('is on for everybody once the EU/EEA is open', async () => {
    readStatus.mockResolvedValue({ active: true, euEeaEnabled: true });
    await expect(isEthosScoringEnabledFor('u1')).resolves.toBe(true);
    expect(derive).not.toHaveBeenCalled();
  });

  describe('while the EU/EEA is closed', () => {
    beforeEach(() => readStatus.mockResolvedValue({ active: true, euEeaEnabled: false }));

    it('is on for a person known to live outside it', async () => {
      derive.mockResolvedValue(OUTSIDE);
      await expect(isEthosScoringEnabledFor('u1')).resolves.toBe(true);
    });

    it('is off for a person not known to (unknown counts as inside)', async () => {
      derive.mockResolvedValue(UNKNOWN);
      await expect(isEthosScoringEnabledFor('u1')).resolves.toBe(false);
    });

    it('is off when residency cannot be read', async () => {
      derive.mockRejectedValue(new Error('db down'));
      await expect(isEthosScoringEnabledFor('u1')).resolves.toBe(false);
    });
  });

  it('is off when CrowdSource cannot be read, whatever Oxy knows of the person', async () => {
    readStatus.mockRejectedValue(new Error('down'));
    derive.mockResolvedValue(OUTSIDE);
    await expect(isEthosScoringEnabledFor('u1')).resolves.toBe(false);
  });
});
