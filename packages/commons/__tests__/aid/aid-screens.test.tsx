/**
 * The Aid area (oxy ADR 0071): a denial always shows its reason and the rules
 * applied, and the area says it is separate from reputation.
 */
import type React from 'react';
import { render } from '@testing-library/react';
import type { AidDecision } from '@oxy.so/contracts';
import { LocaleProvider } from '@/lib/i18n/locale-context';
import AidScreen from '@/app/(tabs)/(aid)/index';
import AidDecisionScreen from '@/app/(tabs)/(aid)/[decisionId]';

jest.mock('@/components/ui', () => {
  const R = require('react');
  const Box = ({ children }: { children?: React.ReactNode }) =>
    R.createElement('div', null, children);
  const Titled = ({ title, subtitle }: { title?: string; subtitle?: string }) =>
    R.createElement('div', null, `${title ?? ''} ${subtitle ?? ''}`);
  return {
    Screen: Box,
    SessionGate: Box,
    GroupedList: Box,
    StackHeader: Titled,
    ListRow: Titled,
    LoadingState: () => null,
    Section: ({ title, subtitle, children }: Record<string, React.ReactNode>) =>
      R.createElement('div', null, title, subtitle, children),
    STATE_MIN_HEIGHT: 0,
  };
});
jest.mock('@/constants/icons', () => ({ Icons: { alert: () => null, aid: () => null } }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), setParams: jest.fn() }),
  useLocalSearchParams: () => ({ decisionId: 'denied-1' }),
}));

const denial: AidDecision = {
  id: 'denied-1',
  program: { key: 'housing-aid', name: 'Housing aid' },
  outcome: 'denied',
  criteriaVersion: '2026-1',
  rules: [{ id: 'income', text: 'Monthly income is at most 900 EUR.' }],
  reason: 'The declared income is above the limit.',
  language: 'en',
  signedByStaff: true,
  decidedAt: '2026-12-01T10:00:00.000Z',
  supersedesDecisionId: null,
  supersededByDecisionId: null,
};
const mockDecisions: { data: AidDecision[] } = { data: [denial] };
// The review section is covered in aid-review.test.tsx.
jest.mock('@/components/aid/ReviewSection', () => ({ ReviewSection: () => null }));
jest.mock('@/hooks/aid/useAidDecisions', () => ({
  useAidDecisions: () => ({
    data: mockDecisions.data,
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));

const text = (node: React.ReactElement) =>
  render(<LocaleProvider>{node}</LocaleProvider>).container.textContent ?? '';

it('shows the reason, the rules and their version on a denial', () => {
  const page = text(<AidDecisionScreen />);
  expect(page).toContain('Denied');
  expect(page).toContain(denial.reason);
  expect(page).toContain(denial.rules[0].text);
  expect(page).toContain('2026-1');
  expect(page).toContain('Signed by a person at Oxy.');
});

it('lists decisions and says aid is separate from reputation', () => {
  const page = text(<AidScreen />);
  expect(page).toContain('Housing aid');
  expect(page).toContain('Aid is separate from reputation.');
});

it('says so when there is nothing yet', () => {
  mockDecisions.data = [];
  expect(text(<AidScreen />)).toContain('No aid decisions');
  mockDecisions.data = [denial];
});
