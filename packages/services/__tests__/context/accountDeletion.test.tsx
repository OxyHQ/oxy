/**
 * @jest-environment-options {"url": "https://app.mention.earth/"}
 *
 * Deleting an account, from the panel down to the HTTP client, in both orders
 * the server's two messages can arrive in.
 *
 * The server signs the account out of every device FIRST (a `session_state`
 * push) and answers the `DELETE` after, so in production the push usually wins.
 * It used to cost the answer: the client had changed sessions, the response was
 * discarded as another session's, "Your account is deleted" never showed, and
 * the stored session stayed in the browser.
 *
 * Everything is real but the network: the HTTP client, the device session
 * client, the runtime, the stored credential and the panel. The app around them
 * resets its tree when the account changes, as Mention does, which remounts the
 * panel in the middle of its own deletion.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DeviceSessionState } from '@oxy.so/contracts';
import { OxyServices } from '@oxy.so/core';
import { AUTH_STATE_STORAGE_KEY } from '@oxy.so/core/session';
import { surfaces } from '@oxy.so/bloom/surfaces';
import { toast } from '@oxy.so/bloom/toast';

type Handler = (payload: unknown) => void;
const mockSockets: Array<{ handlers: Map<string, Handler> }> = [];
jest.mock('socket.io-client', () => ({
  __esModule: true,
  io: () => {
    const handlers = new Map<string, Handler>();
    mockSockets.push({ handlers });
    return {
      connected: true,
      on: (event: string, handler: Handler) => handlers.set(event, handler),
      off: () => undefined,
      emit: () => undefined,
      connect: () => undefined,
      disconnect: () => undefined,
    };
  },
}));

jest.mock('../../src/ui/hooks/useI18n', () => {
  const { translate } = jest.requireActual('@oxy.so/core');
  return {
    __esModule: true,
    useI18n: () => ({
      t: (key: string, vars?: Record<string, string | number>) => translate('en-US', key, vars),
      locale: 'en-US',
    }),
  };
});

import { OxyRuntimeProvider, useOxy } from '../../src/ui/context/OxyContext';
import { SurfaceOwnerContext } from '../../src/ui/hooks/useSurfaceOwner';
import DeleteAccountScreen from '../../src/ui/screens/DeleteAccountScreen';

const DEVICE = 'dev-1';
const ADA = { accountId: 'ada-id', sessionId: 'sess-ada', authuser: 0 };
const BOB = { accountId: 'bob-id', sessionId: 'sess-bob', authuser: 1 };
const USERS: Record<string, object> = {
  'ada-id': { id: 'ada-id', username: 'ada', name: { displayName: 'Ada' } },
  'bob-id': { id: 'bob-id', username: 'bob', name: { displayName: 'Bob' } },
};
const DONE = 'Your account is deleted.';

const jwt = (account: { accountId: string; sessionId: string }) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${part({ alg: 'none', typ: 'JWT' })}.${part({ userId: account.accountId, sessionId: account.sessionId, exp })}.sig`;
};
/** jsdom has no `Response`: what the HTTP client reads of one. */
const json = (data: unknown, status = 200) => {
  const body = status < 400 ? { data } : data;
  return {
    ok: status < 400,
    status,
    statusText: '',
    headers: new Map([['content-type', 'application/json']]),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
};

/** The API, as far as a device and a deletion go. */
function fakeServer(initial: Array<typeof ADA>) {
  let accounts = initial;
  let revision = 1;
  let answerDeletion: (response: Response) => void = () => undefined;
  const requests: string[] = [];
  const state = (): DeviceSessionState => ({
    deviceId: DEVICE,
    accounts,
    activeAccountId: accounts[0]?.accountId ?? null,
    revision,
    updatedAt: revision,
  });
  const bearerAccount = (init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
    const held = accounts.find((account) => auth.includes(jwt(account).split('.')[1]));
    return held ?? null;
  };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${path}`);
    if (method === 'DELETE' && path === '/users/me') {
      return new Promise((resolve) => {
        answerDeletion = resolve;
      });
    }
    if (path === '/session/device/token') {
      const active = accounts[0];
      if (!active) return json({ message: 'invalid_device_secret' }, 401);
      return json({
        accessToken: jwt(active),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        nextDeviceSecret: 'device-secret',
        state: state(),
      });
    }
    if (path.startsWith('/auth/oauth/client')) {
      return json({
        application: {
          id: 'app',
          name: 'App',
          type: 'first_party',
          isOfficial: true,
          isInternal: false,
          scopes: [],
        },
      });
    }
    if (path === '/users/by-ids') {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      return json(ids.map((id) => USERS[id]));
    }
    const holder = bearerAccount(init);
    if (!holder) return json({ message: 'Invalid session', code: 'UNAUTHORIZED' }, 401);
    if (path === '/users/me') return json(USERS[holder.accountId]);
    if (path === '/session/device/state') return json({ state: state(), activeToken: jwt(holder) });
    if (path === '/auth/methods' || path.endsWith('/sign-in-methods')) {
      return json({
        hasEmail: false,
        hasPassword: true,
        totpEnabled: false,
        backupCodesRemaining: 0,
      });
    }
    return json({ message: 'not here', code: 'NOT_FOUND' }, 404);
  };
  return {
    fetch,
    requests,
    /** The first thing a deletion does that the device hears about. */
    signOutDeleted: () => {
      accounts = accounts.filter((account) => account.accountId !== ADA.accountId);
      revision += 1;
    },
    push: () => {
      for (const socket of mockSockets) socket.handlers.get('session_state')?.(state());
    },
    answer: (response: Response) => answerDeletion(response),
  };
}

const methods = { hasEmail: false, hasPassword: true, totpEnabled: false, backupCodesRemaining: 0 };
jest.mock('../../src/ui/hooks/queries/useAuthMethods', () => ({
  __esModule: true,
  useSignInMethods: () => ({ status: 'success', value: methods, refresh: jest.fn() }),
}));

const surface = { current: {} as object };
const onClose = jest.fn();

/** An app that resets its tree for a new account, with the surface host inside. */
function App() {
  const { user } = useOxy();
  return (
    <div key={user?.id ?? 'signed-out'}>
      <span data-testid="viewer">{user?.username ?? 'nobody'}</span>
      <SurfaceOwnerContext.Provider value={surface.current}>
        <DeleteAccountScreen onClose={onClose} />
      </SurfaceOwnerContext.Provider>
    </div>
  );
}

const originalFetch = globalThis.fetch;
let server: ReturnType<typeof fakeServer>;
let boots = 0;

async function openSignedIn(accounts: Array<typeof ADA>) {
  server = fakeServer(accounts);
  globalThis.fetch = server.fetch as typeof globalThis.fetch;
  window.localStorage.setItem(
    AUTH_STATE_STORAGE_KEY,
    JSON.stringify({
      sessionId: ADA.sessionId,
      userId: ADA.accountId,
      deviceId: DEVICE,
      deviceSecret: 'device-secret',
    }),
  );
  boots += 1;
  const baseURL = `https://api-${boots}.test.invalid`;
  render(
    <OxyRuntimeProvider
      oxyServices={new OxyServices({ baseURL, enableCache: false, enableRetry: false })}
      clientId="oxy_test_registered"
    >
      <App />
    </OxyRuntimeProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('viewer').textContent).toBe('ada'));
  await waitFor(() => expect(mockSockets.length).toBeGreaterThan(0));
}

async function sendDeletion() {
  fireEvent.change(screen.getByTestId('delete-account-confirm'), { target: { value: 'ada' } });
  fireEvent.change(screen.getByTestId('reauth-password'), { target: { value: 'pw' } });
  fireEvent.click(screen.getByTestId('reauth-submit'));
  await waitFor(() => expect(server.requests).toContain('DELETE /users/me'));
}

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));
const stored = () => window.localStorage.getItem(AUTH_STATE_STORAGE_KEY);
const pushFirst = async (response: Response) => {
  server.signOutDeleted();
  await act(async () => server.push());
  await settle();
  await act(async () => server.answer(response));
  await settle();
};
const answerFirst = async (response: Response) => {
  server.signOutDeleted();
  await act(async () => server.answer(response));
  await settle();
  await act(async () => server.push());
  await settle();
};

beforeEach(() => {
  jest.clearAllMocks();
  mockSockets.length = 0;
  surface.current = {};
  window.localStorage.clear();
  (surfaces.confirm as jest.Mock).mockResolvedValue(true);
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe.each([
  ['the sign-out push arrives before the answer', pushFirst],
  ['the answer arrives before the sign-out push', answerFirst],
])('%s', (_order, deliver) => {
  it('says the account is deleted, closes, and leaves nothing of its session', async () => {
    await openSignedIn([ADA]);
    await sendDeletion();
    await deliver(json({ message: 'deleted' }));

    expect(toast.success).toHaveBeenCalledWith(DONE);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(screen.getByText(DONE)).toBeTruthy();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('viewer').textContent).toBe('nobody');
    expect(stored()).toBeNull();
  });

  it("leaves the device's other account signed in, and active here", async () => {
    await openSignedIn([ADA, BOB]);
    await sendDeletion();
    await deliver(json({ message: 'deleted' }));

    expect(toast.success).toHaveBeenCalledWith(DONE);
    // The screen still says so while it closes; it never offers to delete Bob.
    expect(screen.getByText(DONE)).toBeTruthy();
    expect(screen.queryByTestId('delete-account-confirm')).toBeNull();
    expect(screen.getByTestId('viewer').textContent).toBe('bob');
    expect(JSON.parse(stored() ?? 'null')).toMatchObject({
      userId: BOB.accountId,
      sessionId: BOB.sessionId,
      deviceSecret: 'device-secret',
    });
    expect(server.requests).not.toContain('POST /session/device/signout');
  });
});

it('waits for the answer once signed out, without offering the step again', async () => {
  await openSignedIn([ADA]);
  await sendDeletion();
  server.signOutDeleted();
  await act(async () => server.push());
  await settle();

  expect(screen.getByTestId('viewer').textContent).toBe('nobody');
  expect(screen.queryByTestId('delete-account-confirm')).toBeNull();
  expect(toast.success).not.toHaveBeenCalled();
  await act(async () => server.answer(json({ message: 'deleted' })));
  await settle();
  expect(toast.success).toHaveBeenCalledWith(DONE);
});

it('never says "deleted" when the server refused after signing the account out', async () => {
  await openSignedIn([ADA]);
  await sendDeletion();
  await pushFirst(json({ message: 'boom', code: 'INTERNAL_ERROR' }, 500));

  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

it('keeps the account signed in, and says why in place, when the server refuses', async () => {
  await openSignedIn([ADA]);
  await sendDeletion();
  await act(async () => server.answer(json({ message: 'busy', code: 'CONFLICT' }, 409)));
  await settle();

  expect(screen.getByRole('alert')).toBeTruthy();
  expect(toast.error).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.getByTestId('viewer').textContent).toBe('ada');
  expect(stored()).not.toBeNull();
});

it('a push that is not a deletion still keeps the stored credential', async () => {
  await openSignedIn([ADA]);
  server.signOutDeleted();
  await act(async () => server.push());
  await settle();

  expect(screen.getByTestId('viewer').textContent).toBe('nobody');
  expect(stored()).not.toBeNull();
});
