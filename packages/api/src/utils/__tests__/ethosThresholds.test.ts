import {
  ETHOS_APPEAL_URL,
  ETHOS_THRESHOLD_CAPS,
  ETHOS_THRESHOLD_FEATURES,
  ETHOS_THRESHOLD_MAX_DAILY_STEP,
  ETHOS_THRESHOLD_MIN_ACTIVE_POPULATION,
  ETHOS_THRESHOLD_NOTICE_DAYS,
} from '../ethosThresholds.constants';
import {
  clampThreshold,
  deriveEthosAccess,
  deriveEthosTier,
  planThresholdUpdate,
  type ThresholdPlanInput,
  type ThresholdState,
} from '../ethosThresholds';

const NOW = new Date('2026-12-14T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const BIG = ETHOS_THRESHOLD_MIN_ACTIVE_POPULATION * 10;

function plan(overrides: Partial<ThresholdPlanInput> & { state?: ThresholdState }) {
  return planThresholdUpdate({
    feature: 'links',
    state: { current: 0, pending: null },
    raw: 0,
    activePopulation: BIG,
    scoringEnabled: true,
    previousRunScoringEnabled: true,
    now: NOW,
    ...overrides,
  });
}

describe('planThresholdUpdate', () => {
  describe('inert while scoring is off', () => {
    it.each([0, 3, 99])('moves nothing and announces nothing for a measured %i', (raw) => {
      const state = { current: 0, pending: null };
      const result = plan({ scoringEnabled: false, raw, state });
      expect(result.action).toBe('inert');
      expect(result.next).toBe(state);
      expect(result.announce).toBe(false);
    });

    it('does not apply a pending raise that came due while off', () => {
      const state = {
        current: 1,
        pending: { value: 2, effectiveAt: new Date(NOW.getTime() - DAY) },
      };
      const result = plan({ scoringEnabled: false, raw: 5, state });
      expect(result.next).toEqual(state);
      expect(result.announce).toBe(false);
    });

    it('still reports what the formula wanted, clamped, for the history', () => {
      expect(plan({ scoringEnabled: false, raw: 400 }).target).toBe(ETHOS_THRESHOLD_CAPS.links);
    });
  });

  it('moves nothing for too small a population', () => {
    const result = plan({ raw: 4, activePopulation: ETHOS_THRESHOLD_MIN_ACTIVE_POPULATION - 1 });
    expect(result.action).toBe('small_population');
    expect(result.next.current).toBe(0);
    expect(result.next.pending).toBeNull();
    expect(result.announce).toBe(false);
  });

  it('leaves everyone at 0 untouched while the percentile is 0', () => {
    const result = plan({ raw: 0 });
    expect(result.action).toBe('unchanged');
    expect(result.next).toEqual({ current: 0, pending: null });
  });

  it('never goes below the floor, whatever is measured', () => {
    expect(clampThreshold('links', -50)).toBe(0);
    expect(plan({ raw: -50 }).next.current).toBe(0);
  });

  it('never asks for more than the cap', () => {
    for (const feature of ETHOS_THRESHOLD_FEATURES) {
      expect(clampThreshold(feature, 10_000)).toBe(ETHOS_THRESHOLD_CAPS[feature]);
    }
  });

  describe('a raise', () => {
    it('is announced as pending, effective after the notice, never made current at once', () => {
      const result = plan({ raw: 1 });
      expect(result.action).toBe('raise_announced');
      expect(result.announce).toBe(true);
      expect(result.next.current).toBe(0);
      expect(result.next.pending).toEqual({
        value: 1,
        effectiveAt: new Date(NOW.getTime() + ETHOS_THRESHOLD_NOTICE_DAYS * DAY),
      });
    });

    it('moves by at most the daily step toward the target', () => {
      const result = plan({ raw: 5 });
      expect(result.next.pending?.value).toBe(ETHOS_THRESHOLD_MAX_DAILY_STEP);
      expect(result.target).toBe(5);
    });

    it('keeps the notice already given when it is still wanted', () => {
      const effectiveAt = new Date(NOW.getTime() + 3 * DAY);
      const state = { current: 0, pending: { value: 1, effectiveAt } };
      const result = plan({ raw: 5, state });
      expect(result.action).toBe('pending_kept');
      expect(result.next.pending).toEqual({ value: 1, effectiveAt });
      expect(result.announce).toBe(false);
    });

    it('lowers a pending raise without moving its date when less is wanted', () => {
      const effectiveAt = new Date(NOW.getTime() + 3 * DAY);
      const state = { current: 1, pending: { value: 3, effectiveAt } };
      // Wants 2: one step above current is 2, below the pending 3.
      const result = plan({ raw: 2, state });
      expect(result.action).toBe('pending_lowered');
      expect(result.next).toEqual({ current: 1, pending: { value: 2, effectiveAt } });
    });

    it('drops a pending raise nobody wants any more', () => {
      const state = {
        current: 1,
        pending: { value: 2, effectiveAt: new Date(NOW.getTime() + 3 * DAY) },
      };
      const result = plan({ raw: 1, state });
      expect(result.action).toBe('pending_cancelled');
      expect(result.next).toEqual({ current: 1, pending: null });
    });

    it('becomes the threshold in force only once its notice has ended', () => {
      const before = {
        current: 0,
        pending: { value: 1, effectiveAt: new Date(NOW.getTime() + 1) },
      };
      expect(plan({ raw: 1, state: before }).next.current).toBe(0);

      const due = { current: 0, pending: { value: 1, effectiveAt: NOW } };
      const result = plan({ raw: 1, state: due });
      expect(result.action).toBe('raise_applied');
      expect(result.next).toEqual({ current: 1, pending: null });
    });

    it('can announce the next step in the run that applies the last', () => {
      const due = { current: 0, pending: { value: 1, effectiveAt: NOW } };
      const result = plan({ raw: 5, state: due });
      expect(result.next.current).toBe(1);
      expect(result.next.pending?.value).toBe(2);
      expect(result.announce).toBe(true);
    });

    it('is announced again from today when it came due while nothing was enforced', () => {
      const due = { current: 0, pending: { value: 1, effectiveAt: new Date(NOW.getTime() - DAY) } };
      const result = plan({ raw: 1, state: due, previousRunScoringEnabled: false });
      expect(result.action).toBe('raise_reannounced');
      expect(result.next.current).toBe(0);
      expect(result.next.pending?.effectiveAt).toEqual(
        new Date(NOW.getTime() + ETHOS_THRESHOLD_NOTICE_DAYS * DAY),
      );
      expect(result.announce).toBe(true);
    });
  });

  describe('a decrease', () => {
    it('applies at once, by at most the daily step, and drops any pending raise', () => {
      const state = {
        current: 4,
        pending: { value: 5, effectiveAt: new Date(NOW.getTime() + 3 * DAY) },
      };
      const result = plan({ raw: 0, state });
      expect(result.action).toBe('lowered');
      expect(result.next).toEqual({ current: 3, pending: null });
      expect(result.announce).toBe(false);
    });
  });
});

describe('deriveEthosTier', () => {
  it.each([
    [-1, 0, 'negative'],
    [-500, 3, 'negative'],
    [0, 0, 'new'],
    [0, 3, 'new'],
    [1, 0, 'established'],
    [2, 3, 'new'],
    [3, 3, 'established'],
    [99, 3, 'established'],
    [100, 3, 'trusted'],
  ] as const)('a balance of %i with a links bar of %i is %s', (balance, bar, tier) => {
    expect(deriveEthosTier(balance, bar)).toBe(tier);
  });
});

describe('deriveEthosAccess', () => {
  const current = { links: 2, dmStrangers: 3, createCommunity: 5 };

  it('allows everything whatever the balance while scoring is off', () => {
    for (const balance of [-1000, -1, 0, 1]) {
      expect(deriveEthosAccess({ scoringEnabled: false, balance, current })).toEqual({
        canPost: true,
        features: { links: true, dmStrangers: true, createCommunity: true },
      });
    }
  });

  it('closes posting only below 0 when scoring is on', () => {
    expect(deriveEthosAccess({ scoringEnabled: true, balance: -1, current }).canPost).toBe(false);
    expect(deriveEthosAccess({ scoringEnabled: true, balance: 0, current }).canPost).toBe(true);
  });

  it('opens each extra at or above its own threshold', () => {
    expect(deriveEthosAccess({ scoringEnabled: true, balance: 3, current }).features).toEqual({
      links: true,
      dmStrangers: true,
      createCommunity: false,
    });
  });

  it('leaves an account at exactly 0 able to use every extra while the thresholds are 0', () => {
    const floor = { links: 0, dmStrangers: 0, createCommunity: 0 };
    expect(deriveEthosAccess({ scoringEnabled: true, balance: 0, current: floor })).toEqual({
      canPost: true,
      features: { links: true, dmStrangers: true, createCommunity: true },
    });
  });

  it('takes the extras from an account at exactly 0 once a threshold is above 0, but never posting', () => {
    const raised = { links: 1, dmStrangers: 0, createCommunity: 0 };
    const access = deriveEthosAccess({ scoringEnabled: true, balance: 0, current: raised });
    expect(access.canPost).toBe(true);
    expect(access.features.links).toBe(false);
    expect(access.features.dmStrangers).toBe(true);
  });
});

describe('ETHOS_APPEAL_URL', () => {
  it('is an https address on Mention (mention.org), under the moderation appeals', () => {
    const url = new URL(ETHOS_APPEAL_URL);
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('mention.org');
    expect(url.pathname).toBe('/moderation/appeals');
  });
});
