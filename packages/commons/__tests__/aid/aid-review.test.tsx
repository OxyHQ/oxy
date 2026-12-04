/**
 * Asking for a jury review (oxy ADR 0072): the consent says what the jury sees
 * and never sees and when the case data goes, nothing is sent without it, and
 * the jury's statement of reasons is shown rule by rule.
 */
import type React from 'react';
import { fireEvent, render } from '@testing-library/react';
import type { AidDecision, AidReview } from '@oxy.so/contracts';
import { LocaleProvider } from '@/lib/i18n/locale-context';
import RequestAidReviewScreen from '@/app/(tabs)/(aid)/review/[decisionId]';
import { ReviewSection } from '@/components/aid/ReviewSection';

jest.mock('@/components/ui', () => {
  const R = require('react');
  const Box = ({ children }: { children?: React.ReactNode }) =>
    R.createElement('div', null, children);
  return {
    KeyboardAwareScrollViewWrapper: Box,
    SCREEN_PADDING: 0,
    StackHeader: ({ title }: { title: string }) => R.createElement('div', null, title),
    Section: ({ title, subtitle, children }: Record<string, React.ReactNode>) =>
      R.createElement('div', null, title, subtitle, children),
  };
});
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ decisionId: 'denied-1' }),
}));

const mockMutate = jest.fn();
const mockReview: { data: AidReview | null } = { data: null };
const idle = { isPending: false, error: null };
jest.mock('@/hooks/aid/useAidReview', () => ({
  useAidReview: () => ({
    data: mockReview.data,
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  }),
  useRequestAidReview: () => ({ ...idle, mutate: mockMutate }),
  useAppealAidReview: () => ({ ...idle, mutate: jest.fn() }),
}));

const decision: AidDecision = {
  id: 'denied-1',
  program: { key: 'housing-aid', name: 'Housing aid' },
  outcome: 'denied',
  criteriaVersion: '1',
  rules: [{ id: 'income', text: 'Monthly income is at most 900 EUR.' }],
  reason: 'The declared income is above the limit.',
  language: 'en',
  signedByStaff: true,
  decidedAt: '2026-12-01T10:00:00.000Z',
  supersedesDecisionId: null,
  supersededByDecisionId: null,
};

const page = (node: React.ReactElement) => render(<LocaleProvider>{node}</LocaleProvider>);

it('says what the jury sees, and sends nothing without consent', () => {
  const screen = page(<RequestAidReviewScreen />);
  const text = screen.container.textContent ?? '';
  expect(text).toContain('A blind jury of 5 people, from any country');
  expect(text).toContain('never sees your name, bio, photo or reputation');
  expect(text).toContain('deleted 30 days after the final decision');

  fireEvent.click(screen.getByTestId('aid-submit-review'));
  expect(mockMutate).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByTestId('aid-submit-review'));
  expect(mockMutate).toHaveBeenCalledWith([], expect.anything());
});

it('offers a review on a denial nobody has asked about', () => {
  mockReview.data = null;
  expect(
    page(<ReviewSection decision={decision} />).getByTestId('aid-request-review'),
  ).toBeTruthy();
});

it("shows the jury's reasons, and that an overturn waits for a person", () => {
  mockReview.data = {
    id: 'review-1',
    decisionId: decision.id,
    status: 'decided',
    round: 1,
    requestedAt: '2026-12-02T10:00:00.000Z',
    activity: ['I lost my job.'],
    jury: [
      {
        round: 1,
        outcome: 'denial_overturned',
        panelSize: 5,
        agreeingVotes: 4,
        criteria: [{ ruleId: 'income', finding: 'met' }],
        decidedAt: '2026-12-03T10:00:00.000Z',
      },
    ],
    appealableUntil: '2027-01-02T10:00:00.000Z',
    dataDeletedAt: null,
  };
  const screen = page(<ReviewSection decision={decision} />);
  const text = screen.container.textContent ?? '';
  expect(text).toContain('4 of 5 jurors agreed.');
  expect(text).toContain(decision.rules[0].text);
  expect(text).toContain('The jury found this rule was met.');
  expect(text).toContain('Nothing changes until they decide.');
  expect(screen.queryByTestId('aid-appeal')).toBeNull();
});
