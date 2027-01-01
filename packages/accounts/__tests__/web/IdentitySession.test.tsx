import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IdentitySession } from '../../web/identity/IdentitySession';

const mockBoot = jest.fn();
jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));
jest.mock('@oxy.so/services', () => ({
  OxyProvider: ({ children, ...props }: React.PropsWithChildren) => {
    mockBoot(props);
    return children;
  },
  OxyAuthScreen: ({ children }: React.PropsWithChildren) => children,
  OxyAuthScreenHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <IdentitySession>
        <div>request</div>
      </IdentitySession>
    </MemoryRouter>,
  );
}

beforeEach(() => mockBoot.mockClear());

it.each([
  ['/authorize?token=', 'Nothing was approved'],
  ['/authorize/?token=fixture&client_id=example', 'Nothing was approved'],
  ['/authorize?prompt=none&token=fixture', 'Oxy always asks you first'],
  ['/authorize?prompt=none', 'Oxy always asks you first'],
])('does not boot a client or read the session on %s', (path, heading) => {
  open(path);
  expect(screen.getByRole('heading').textContent).toBe(heading);
  expect(screen.queryByText('request')).toBeNull();
  expect(mockBoot).not.toHaveBeenCalled();
});

it.each([
  '/authorize?client_id=fixture&prompt=consent',
  '/login',
  '/device',
  '/mcp/link',
  '/email-signin',
])('keeps the Accounts registration on %s', (path) => {
  open(path);
  expect(screen.getByText('request')).toBeTruthy();
  expect(mockBoot).toHaveBeenCalledWith({
    baseURL: 'https://api.oxy.so',
    authRedirectUri: 'https://accounts.oxy.so',
    clientId: expect.stringMatching(/^oxy_dk_/),
  });
});
