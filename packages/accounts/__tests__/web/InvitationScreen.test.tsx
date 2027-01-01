import { StrictMode } from 'react';
import { act, render } from '@testing-library/react';
import InvitationScreen from '../../components/invitation-screen.web';

const mockPresentation = jest.fn();
const mockRouter = { setParams: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('@oxy.so/services', () => ({
  AccountInvitationAcceptance: ({ token }: { token: string }) => {
    mockPresentation(token, window.location.hash);
    return null;
  },
}));

beforeEach(() => {
  mockPresentation.mockClear();
  mockRouter.setParams.mockClear();
  window.history.replaceState({ key: 'original' }, '', '/invitation?lang=en#fixture');
});

it('clears the fragment before handing an in-memory token to the SDK', () => {
  const length = window.history.length;
  render(
    <StrictMode>
      <InvitationScreen />
    </StrictMode>,
  );
  expect(mockPresentation).toHaveBeenLastCalledWith('fixture', '');
  expect(mockRouter.setParams).toHaveBeenCalledWith({ '#': '' });
  expect(window.location.pathname + window.location.search).toBe('/invitation?lang=en');
  expect(window.history.state).toEqual({ key: 'original' });
  expect(window.history.length).toBe(length);
});

it('accepts a replacement link without persisting it or restoring it on reload', () => {
  const { unmount } = render(<InvitationScreen />);
  act(() => {
    window.history.replaceState({}, '', '/invitation#second');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  expect(mockPresentation).toHaveBeenLastCalledWith('second', '');
  unmount();
  render(<InvitationScreen />);
  expect(mockPresentation).toHaveBeenLastCalledWith('', '');
});

it('leaves other pages alone while the invitation is mounted in the background', () => {
  render(<InvitationScreen />);
  act(() => {
    window.history.replaceState({}, '', '/security#devices');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  expect(window.location.hash).toBe('#devices');
  expect(mockPresentation).toHaveBeenLastCalledWith('fixture', '');
});
