import {
  deriveTrustLevel,
  deriveTrustScore,
  trustLevelSchema,
  trustScoreSchema,
} from '../trustLevel';

describe('deriveTrustLevel', () => {
  it.each([
    [-5, 0],
    [0, 0],
    [1, 1],
    [24, 1],
    [25, 2],
    [99, 2],
    [100, 3],
    [499, 3],
    [500, 4],
    [100000, 4],
  ])('total %d is level %d', (total, level) => {
    expect(deriveTrustLevel(total, false)).toBe(level);
    expect(trustLevelSchema.safeParse(level).success).toBe(true);
  });

  it('reads a restricted account as 0 whatever it earned, so the level never marks a sanction', () => {
    expect(deriveTrustLevel(900, true)).toBe(0);
  });
});

describe('deriveTrustScore', () => {
  it.each([
    [-5, 0],
    [0, 0],
    [1, 0],
    [9, 0],
    [9.99, 0],
    [10, 1],
    [25, 2],
    [100, 10],
    [500, 50],
    [999, 99],
    [1000, 100],
    [100000, 100],
  ])('total %d scores %d', (total, score) => {
    expect(deriveTrustScore(total, false)).toBe(score);
    expect(trustScoreSchema.safeParse(score).success).toBe(true);
  });

  it('reads a restricted account as 0 whatever it earned', () => {
    expect(deriveTrustScore(900, true)).toBe(0);
  });

  it('never decreases as the total grows', () => {
    let previous = 0;
    for (let total = 0; total <= 1500; total += 1) {
      const score = deriveTrustScore(total, false);
      expect(score).toBeGreaterThanOrEqual(previous);
      previous = score;
    }
  });

  it('is an integer 0-100 on the schema', () => {
    expect(trustScoreSchema.safeParse(101).success).toBe(false);
    expect(trustScoreSchema.safeParse(4.5).success).toBe(false);
  });
});
