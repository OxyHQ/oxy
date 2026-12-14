import {
  REPEAT_INFRINGER_POLICY,
  juryDeadline,
  repeatInfringerAction,
  uncontestedDeadline,
} from '../repeatInfringerPolicy';

describe('repeat-infringer policy', () => {
  it('does nothing below the warning, warns at two, suspends at three and longer at five', () => {
    expect(repeatInfringerAction(0)).toEqual({ kind: 'none' });
    expect(repeatInfringerAction(1)).toEqual({ kind: 'none' });
    expect(repeatInfringerAction(2)).toEqual({ kind: 'warn', confirmed: 2 });
    expect(repeatInfringerAction(3)).toEqual({ kind: 'suspend_uploads', confirmed: 3, days: 30 });
    expect(repeatInfringerAction(4)).toEqual({ kind: 'suspend_uploads', confirmed: 4, days: 30 });
    expect(repeatInfringerAction(5)).toEqual({ kind: 'suspend_uploads', confirmed: 5, days: 90 });
    expect(repeatInfringerAction(40)).toEqual({ kind: 'suspend_uploads', confirmed: 40, days: 90 });
  });

  it('never terminates an account by itself', () => {
    expect(REPEAT_INFRINGER_POLICY.terminateAutomatically).toBe(false);
  });

  it('counts the days the policy names', () => {
    const from = new Date('2026-12-01T00:00:00Z');
    expect(uncontestedDeadline(from).toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(juryDeadline(from).toISOString()).toBe('2027-01-30T00:00:00.000Z');
  });
});
