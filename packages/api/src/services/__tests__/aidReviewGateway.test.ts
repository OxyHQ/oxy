/**
 * ADR 0072: what Oxy sends CrowdSource is the whole of what a jury sees, as
 * Oxy's own workload acting for the applicant, and nothing about who they are.
 */
const mockConsent = jest.fn(async () => ({
  consentId: 'consent-1',
  consentVersion: '1',
  acceptedAt: '2026-12-04T00:00:00.000Z',
}));
const mockOpen = jest.fn(async (_review: unknown) => ({
  aidReviewId: 'remote-1',
  externalReviewId: 'review-1',
  status: 'decided',
  revision: 1,
  openedAt: '2026-12-04T00:00:00.000Z',
  decision: {
    revision: 1,
    outcome: 'denial_upheld',
    statement: {
      summary: 'ignored',
      panelSize: 5,
      agreeingVotes: 3,
      criteria: [{ ruleId: 'income', finding: 'not_met' }],
    },
    publishedAt: '2026-12-04T01:00:00.000Z',
  },
  appealableUntil: '2027-01-03T01:00:00.000Z',
}));
const mockDispose = jest.fn();
const mockForOxy = jest.fn((_options: unknown) => ({
  aidReviews: { consent: mockConsent, open: mockOpen },
  dispose: mockDispose,
}));
jest.mock('@crowdsource.you/core', () => ({
  crowdSourceForOxyService: (options: unknown) => mockForOxy(options),
  CrowdSourceApiError: class extends Error {},
}));
jest.mock('@crowdsource.you/contracts', () => ({ AID_CONSENT_VERSION: '1' }));
jest.mock('@oxy.so/core/server', () => ({ OxyServer: class {} }));
jest.mock('@oxy.so/core/server/aws', () => ({ createAwsWorkloadCredentialProvider: () => ({}) }));

import { aidReviewGateway } from '../aidReviewGateway';

it('acts for the applicant and sends only the reason, the rules and the activity', async () => {
  const remote = await aidReviewGateway.open('applicant-account', {
    externalReviewId: 'review-1',
    language: 'es',
    reason: 'Los ingresos declarados superan el límite.',
    rules: [{ id: 'income', text: 'Ingresos de 900 EUR al mes como máximo.' }],
    activity: ['Perdí el trabajo en octubre.'],
  });
  expect(mockForOxy).toHaveBeenCalledWith(
    expect.objectContaining({ actingFor: { accountId: 'applicant-account' } }),
  );
  expect(mockOpen.mock.calls[0][0]).toEqual({
    externalReviewId: 'review-1',
    consentId: 'consent-1',
    language: 'es',
    denial: { reason: 'Los ingresos declarados superan el límite.' },
    criteria: [{ ruleId: 'income', text: 'Ingresos de 900 EUR al mes como máximo.' }],
    activity: [{ activityId: 'a1', description: 'Perdí el trabajo en octubre.' }],
  });
  expect(JSON.stringify(mockOpen.mock.calls[0][0])).not.toContain('applicant-account');
  expect(remote).toEqual({
    id: 'remote-1',
    status: 'decided',
    round: 1,
    decision: {
      round: 1,
      outcome: 'denial_upheld',
      panelSize: 5,
      agreeingVotes: 3,
      criteria: [{ ruleId: 'income', finding: 'not_met' }],
      decidedAt: '2026-12-04T01:00:00.000Z',
    },
    appealableUntil: '2027-01-03T01:00:00.000Z',
  });
  expect(mockDispose).toHaveBeenCalled();
});
