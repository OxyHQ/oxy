/**
 * @jest-environment-options {"url": "https://app.mention.earth/"}
 *
 * Signing in again on a page somebody signed out of, from the panel down to the
 * HTTP client, with the server's own order and timing.
 *
 * Signing the last account out revokes the device's credentials, so the next
 * sign-in gets a NEW device. The client still held the old device's state, with
 * nobody on it: the directory read that the new session starts was answered
 * while the session was being registered, woke the projection, and the old
 * device's "nobody is signed in" ended the session just installed. The screen
 * said "Something went wrong" over a code the server had accepted, and went on
 * asking about the spent request (401), with the person signed in on reload.
 *
 * Everything is real but the network, and the app around the panel resets its
 * tree when the account changes, as Mention does.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OxyServices } from '@oxy.so/core';
import { AUTH_STATE_STORAGE_KEY } from '@oxy.so/core/session';

type Handler = (payload: unknown) => void;
interface MockSocket {
  /** The device whose room the handshake joined. */
  device: string | null;
  open: boolean;
  handlers: Map<string, Handler>;
}
const mockSockets: MockSocket[] = [];
jest.mock('socket.io-client', () => ({
  __esModule: true,
  io: (_url: string, options: { auth: (cb: (data: Record<string, string>) => void) => void }) => {
    const socket: MockSocket = { device: null, open: true, handlers: new Map() };
    options.auth((data) => {
      const claims = data.token
        ? JSON.parse(Buffer.from(data.token.split('.')[1], 'base64url').toString())
        : data;
      socket.device = claims.deviceId ?? null;
    });
    mockSockets.push(socket);
    return {
      get connected() {
        return socket.open;
      },
      on: (event: string, handler: Handler) => socket.handlers.set(event, handler),
      off: () => undefined,
      emit: () => undefined,
      connect: () => undefined,
      disconnect: () => {
        socket.open = false;
      },
    };
  },
}));

jest.mock('../../src/ui/hooks/useI18n', () => {
  const { translate } = jest.requireActual('@oxy.so/core');
  const t = (key: string, vars?: Record<string, string | number>) => translate('en-US', key, vars);
  return { __esModule: true, useI18n: () => ({ t, locale: 'en-US' }) };
});

import { OxySignInPanel } from '../../src/ui/components/signIn/OxySignInPanel';
import { OxyRuntimeProvider, useOxy } from '../../src/ui/context/OxyContext';

const USER = { id: 'ada-id', username: 'ada', name: { displayName: 'Ada' } };
const GENERIC = 'Something went wrong. Please try again.';

interface Timing {
  confirm?: number;
  add?: number;
  directory?: number;
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The API as far as one person, their devices and the email sign-in go. */
function fakeServer(timing: Timing) {
  let device = { id: 'dev-1', secret: 'secret-1', revision: 1, session: 'sess-1' as string | null };
  let sessions = 1;
  let devices = 1;
  let spent = false;
  const requests: string[] = [];
  const claims = () => ({
    userId: USER.id,
    sessionId: device.session,
    deviceId: device.id,
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const jwt = () => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${part({ alg: 'none', typ: 'JWT' })}.${part(claims())}.sig`;
  };
  const expiresAt = () => new Date(Date.now() + 3_600_000).toISOString();
  const state = () => ({
    deviceId: device.id,
    accounts: device.session
      ? [{ accountId: USER.id, sessionId: device.session, authuser: 0 }]
      : [],
    activeAccountId: device.session ? USER.id : null,
    revision: device.revision,
    updatedAt: device.revision,
  });
  const directory = () => ({
    deviceId: device.id,
    revision: device.revision,
    activeContextId: device.session ? 'ctx-ada' : null,
    updatedAt: device.revision,
    principals: device.session
      ? [
          {
            id: 'p-ada',
            userId: USER.id,
            authuser: 0,
            user: USER,
            contexts: [
              {
                id: 'ctx-ada',
                accountId: USER.id,
                kind: 'personal',
                relationship: 'self',
                account: { ...USER, color: null },
                onDevice: true,
                available: true,
                active: true,
                lastUsedAt: null,
              },
            ],
          },
        ]
      : [],
  });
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
  const push = () => {
    for (const socket of mockSockets) {
      if (socket.open && socket.device === device.id)
        socket.handlers.get('session_state')?.(state());
    }
  };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input)).pathname;
    requests.push(path);
    const sent = init?.body ? JSON.parse(String(init.body)) : {};
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    const held = auth ? JSON.parse(Buffer.from(auth.split('.')[1], 'base64url').toString()) : null;

    switch (path) {
      case '/auth/signin/email/start':
        spent = false;
        return json({
          requestId: 'req-1',
          requestSecret: 'S'.repeat(43),
          expiresAt: Date.now() + 600_000,
        });
      case '/auth/signin/email/collect':
        return spent
          ? json({ message: 'already used', code: 'SIGNIN_REQUEST_INVALID' }, 401)
          : json({ status: 'pending', expiresAt: Date.now() + 600_000 });
      case '/auth/signin/email/confirm': {
        spent = true;
        sessions += 1;
        const proven =
          sent.device?.deviceId === device.id && sent.device.deviceSecret === device.secret;
        if (!proven) {
          devices += 1;
          device = {
            id: `dev-${devices}`,
            secret: `secret-${devices}`,
            revision: 0,
            session: null,
          };
        }
        device.session = `sess-${sessions}`;
        device.revision += 1;
        await wait(timing.confirm ?? 0);
        return json({
          ...claims(),
          deviceSecret: device.secret,
          accessToken: jwt(),
          expiresAt: expiresAt(),
          user: { id: USER.id, username: USER.username },
        });
      }
      case '/session/device/token':
        if (!device.session || sent.deviceSecret !== device.secret)
          return json({ message: 'invalid_device_secret' }, 401);
        return json({
          accessToken: jwt(),
          expiresAt: expiresAt(),
          nextDeviceSecret: device.secret,
          state: state(),
        });
      case '/users/by-ids':
        return json([USER]);
      default:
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
    if (!held || held.sessionId !== device.session)
      return json({ message: 'Invalid session', code: 'UNAUTHORIZED' }, 401);
    switch (path) {
      case '/session/device/signout':
        // The last account signs out: the device's credentials end with it, and
        // the push leaves before the answer.
        device = { ...device, session: null, secret: 'revoked', revision: device.revision + 1 };
        push();
        await wait(1);
        return json({ state: state(), activeToken: null });
      case '/session/device/add':
        await wait(timing.add ?? 0);
        return json({ state: state(), activeToken: null });
      case '/session/device/state':
        return json({ state: state(), activeToken: null });
      case '/session/device/directory':
        await wait(timing.directory ?? 0);
        return json(directory());
      case '/users/me':
        return json(USER);
      default:
        return json({ message: 'not here', code: 'NOT_FOUND' }, 404);
    }
  };
  return { fetch, requests, push, device: () => device };
}

const onSignedIn = jest.fn();

/** An app that resets its tree for a new account, with the dialog inside. */
function App() {
  const { user, logout } = useOxy();
  return (
    <div key={user?.id ?? 'signed-out'}>
      <span data-testid="viewer">{user?.username ?? 'nobody'}</span>
      <button type="button" data-testid="sign-out" onClick={() => void logout()} />
      <OxySignInPanel host="dialog" onSignedIn={onSignedIn} onCreateAccount={() => undefined} />
    </div>
  );
}

const originalFetch = globalThis.fetch;
let server: ReturnType<typeof fakeServer>;
let boots = 0;
const stored = () => JSON.parse(window.localStorage.getItem(AUTH_STATE_STORAGE_KEY) ?? 'null');
const viewer = () => screen.getByTestId('viewer').textContent;
const settle = (ms = 30) => act(async () => void (await wait(ms)));

async function openSignedIn(timing: Timing) {
  server = fakeServer(timing);
  globalThis.fetch = server.fetch as typeof globalThis.fetch;
  window.localStorage.setItem(
    AUTH_STATE_STORAGE_KEY,
    JSON.stringify({
      sessionId: 'sess-1',
      userId: USER.id,
      deviceId: 'dev-1',
      deviceSecret: 'secret-1',
    }),
  );
  boots += 1;
  render(
    <OxyRuntimeProvider
      oxyServices={
        new OxyServices({
          baseURL: `https://api-signin-${boots}.test.invalid`,
          enableCache: false,
          enableRetry: false,
        })
      }
      clientId="oxy_test_registered"
    >
      <App />
    </OxyRuntimeProvider>,
  );
  await waitFor(() => expect(viewer()).toBe('ada'));
  await waitFor(() => expect(mockSockets.length).toBeGreaterThan(0));
}

async function signOut() {
  fireEvent.click(screen.getByTestId('sign-out'));
  await waitFor(() => expect(viewer()).toBe('nobody'));
  await settle();
}

async function typeCode() {
  const another = screen.queryByTestId('signin-use-another');
  if (another) fireEvent.click(another);
  fireEvent.change(screen.getByTestId('signin-identifier'), {
    target: { value: 'ada@example.com' },
  });
  fireEvent.click(screen.getByTestId('signin-identifier-continue'));
  fireEvent.change(await screen.findByTestId('signin-code'), { target: { value: '123456' } });
  await waitFor(() => expect(server.requests).toContain('/auth/signin/email/confirm'));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSockets.length = 0;
  window.localStorage.clear();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe.each<[string, Timing]>([
  // What production measured: every signed-in read held, the code checked fast.
  [
    'the directory answers while the session is being registered',
    { confirm: 20, add: 60, directory: 20 },
  ],
  [
    'the session is registered before the directory answers',
    { confirm: 20, add: 20, directory: 60 },
  ],
])('signed out, then in again by code: %s', (_order, timing) => {
  it('finishes the sign-in, and asks nothing more about the spent request', async () => {
    await openSignedIn(timing);
    await signOut();
    await typeCode();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    await settle(200);

    expect(server.device().id).toBe('dev-2');
    expect(viewer()).toBe('ada');
    expect(screen.queryByText(GENERIC)).toBeNull();
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(stored()).toMatchObject({ sessionId: 'sess-2', deviceId: 'dev-2' });
    const after = server.requests.slice(server.requests.indexOf('/auth/signin/email/confirm'));
    expect(after).not.toContain('/auth/signin/email/collect');
    expect(after.filter((path) => path === '/session/device/add')).toHaveLength(1);
  });

  it('listens to the new device, not the one it left', async () => {
    await openSignedIn(timing);
    await signOut();
    await typeCode();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    await settle(100);

    expect(mockSockets.filter((socket) => socket.open).map((socket) => socket.device)).toEqual([
      'dev-2',
    ]);
  });
});

it('leaves no credential behind when the sign-out push beats its answer', async () => {
  await openSignedIn({});
  await signOut();
  expect(stored()).toBeNull();
});
