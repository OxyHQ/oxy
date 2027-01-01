import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setActiveStore, Store } from '@oxy.so/bloom-data';
import { TermsNoticeBanner } from '../TermsNoticeBanner';

const mockGet = jest.fn();
const mockDismiss = jest.fn();
const mockSession = {
  user: { id: 'ana', kind: 'personal' } as { id: string; kind: string },
  canUsePrivateApi: true,
  currentLanguage: 'en-US',
};
jest.mock('../../context/oxyRuntimeContext', () => {
  const runtime = () => ({
    oxyServices: { termsNotice: { get: mockGet, dismiss: mockDismiss } },
    user: mockSession.user,
    canUsePrivateApi: mockSession.canUsePrivateApi,
    activeSessionId: 'session',
    currentLanguage: mockSession.currentLanguage,
  });
  return { useOxy: runtime, useOptionalOxy: runtime };
});

const notice = (overrides: Record<string, string | null> = {}) => ({
  notice: {
    version: '2026-12-02',
    termsUrl: 'https://oxy.so/transparency/legal/terms/',
    privacyUrl: 'https://oxy.so/transparency/legal/privacy/',
    noticedAt: '2099-01-01T12:00:00.000Z',
    effectiveAt: '2099-01-31T12:00:00.000Z',
    dismissedAt: null,
    acceptedAt: null,
    ...overrides,
  },
});

beforeEach(() => {
  setActiveStore(new Store());
  mockGet.mockReset().mockResolvedValue(notice());
  mockDismiss.mockReset().mockResolvedValue({});
  mockSession.user = { id: 'ana', kind: 'personal' };
  mockSession.canUsePrivateApi = true;
  mockSession.currentLanguage = 'en-US';
});

it('says when the change takes effect and links both documents', async () => {
  render(<TermsNoticeBanner />);
  expect(await screen.findByText(/Changes take effect on January 31, 2099\./)).toBeTruthy();
  expect(screen.getByText('Terms')).toBeTruthy();
  expect(screen.getByText('Privacy Policy')).toBeTruthy();
});

it('writes the notice in Spanish for a Spanish account', async () => {
  mockSession.currentLanguage = 'es-ES';
  render(<TermsNoticeBanner />);
  expect(await screen.findByText(/entran en vigor el 31 de enero de 2099/)).toBeTruthy();
});

it('closes at once and records the dismissal on the server', async () => {
  render(<TermsNoticeBanner />);
  const close = await screen.findByTestId('oxy-terms-notice-dismiss');
  mockGet.mockResolvedValue(notice({ dismissedAt: '2099-01-02T00:00:00.000Z' }));
  await act(async () => {
    fireEvent.click(close);
  });
  expect(mockDismiss).toHaveBeenCalledWith('2026-12-02');
  expect(screen.queryByText(/Changes take effect/)).toBeNull();
});

it('comes back when the dismissal could not be recorded', async () => {
  mockDismiss.mockRejectedValue(new Error('offline'));
  render(<TermsNoticeBanner />);
  const close = await screen.findByTestId('oxy-terms-notice-dismiss');
  await act(async () => {
    fireEvent.click(close);
  });
  expect(screen.getByText(/Changes take effect/)).toBeTruthy();
});

it.each([
  ['dismissed', notice({ dismissedAt: '2099-01-02T00:00:00.000Z' })],
  ['accepted at sign-up', notice({ acceptedAt: '2099-01-01T12:00:00.000Z' })],
  ['already in effect', notice({ effectiveAt: '2020-01-01T00:00:00.000Z' })],
  ['not given to this account', { notice: null }],
])('draws nothing for a notice %s', async (_label, state) => {
  mockGet.mockResolvedValue(state);
  const { container } = render(<TermsNoticeBanner />);
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  await act(async () => {});
  expect(container.textContent).toBe('');
});

it('reads nothing when signed out or for an organization', () => {
  mockSession.canUsePrivateApi = false;
  render(<TermsNoticeBanner />);
  mockSession.canUsePrivateApi = true;
  mockSession.user = { id: 'org', kind: 'organization' };
  render(<TermsNoticeBanner />);
  expect(mockGet).not.toHaveBeenCalled();
});
