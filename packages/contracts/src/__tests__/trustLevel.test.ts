import { deriveTrustLevel, trustLevelSchema } from '../trustLevel';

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
