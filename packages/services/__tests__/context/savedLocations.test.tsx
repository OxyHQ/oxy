/**
 * @jest-environment-options {"url": "https://app.mention.earth/"}
 *
 * The location editor after a reload, from the screen down to the HTTP client.
 *
 * The signed-in profile the runtime holds is refreshed from PUBLIC profiles
 * (`POST /users/by-ids`), which never carry the saved places: those are the
 * owner's, and only `GET /users/me` answers them. The editor seeded itself from
 * that profile, so after a reload it listed nothing, and a save, which replaces
 * the whole list, would have removed the places it had not shown.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OxyServices } from '@oxy.so/core';
import { AUTH_STATE_STORAGE_KEY } from '@oxy.so/core/session';

jest.mock('socket.io-client', () => ({
  __esModule: true,
  io: () => ({
    connected: true,
    on: () => undefined,
    off: () => undefined,
    emit: () => undefined,
    connect: () => undefined,
    disconnect: () => undefined,
  }),
}));
jest.mock('../../src/ui/hooks/useI18n', () => {
  const { translate } = jest.requireActual('@oxy.so/core');
  const t = (key: string, vars?: Record<string, string | number>) => translate('en-US', key, vars);
  return { __esModule: true, useI18n: () => ({ t, locale: 'en-US' }) };
});

import { OxyRuntimeProvider, useOxy } from '../../src/ui/context/OxyContext';
import {
  type SurfaceHeaderContent,
  SurfaceHeaderContext,
} from '../../src/ui/hooks/useSurfaceHeader';
import EditProfileFieldScreen from '../../src/ui/screens/EditProfileFieldScreen';

const PUBLIC = { id: 'ada-id', username: 'ada', name: { displayName: 'Ada' } };
/** As `GET /users/me` answers it. */
const TESTVILLE = {
  id: 'location-1',
  name: 'Testville',
  type: 'home',
  address: { city: 'Testville', country: 'Spain' },
  coordinates: { lat: 41.3, lon: 2.1 },
  metadata: { placeId: 'place-1' },
  createdAt: '2027-01-02T05:39:32.000Z',
  updatedAt: '2027-01-02T05:39:32.000Z',
};

const jwt = () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${part({ alg: 'none', typ: 'JWT' })}.${part({ userId: 'ada-id', sessionId: 'sess-ada', deviceId: 'dev-1', exp })}.sig`;
};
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
const STATE = {
  deviceId: 'dev-1',
  accounts: [{ accountId: 'ada-id', sessionId: 'sess-ada', authuser: 0 }],
  activeAccountId: 'ada-id',
  revision: 1,
  updatedAt: 1,
};

let locations: unknown[];
let saved: Array<{ locations?: Array<Record<string, unknown>> }>;
/** Holds or refuses the owner's own read. */
let ownRead: () => Promise<Response>;
const ownProfile = () => json({ ...PUBLIC, languages: ['en-US'], locations });

const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const path = new URL(String(input)).pathname;
  switch (path) {
    case '/session/device/token':
      return json({
        accessToken: jwt(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        nextDeviceSecret: 'device-secret',
        state: STATE,
      });
    case '/session/device/state':
      return json({ state: STATE, activeToken: null });
    case '/users/by-ids':
      return json([PUBLIC]);
    case '/users/me':
      if (init?.method === 'PUT') {
        saved.push(JSON.parse(String(init.body)));
        locations = saved[saved.length - 1].locations ?? locations;
        return ownProfile();
      }
      return ownRead();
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
  return json({ message: 'not here', code: 'NOT_FOUND' }, 404);
};

let header: SurfaceHeaderContent | null = null;
const onClose = jest.fn();

function App({ editing }: { editing: boolean }) {
  const { user } = useOxy();
  return (
    <>
      <span data-testid="viewer">{user?.username ?? 'nobody'}</span>
      <span data-testid="public-copy">{String(user?.locations === undefined)}</span>
      {editing ? (
        <SurfaceHeaderContext.Provider
          value={{
            setContent: (content) => {
              header = content;
            },
          }}
        >
          <EditProfileFieldScreen fieldType="location" onClose={onClose} />
        </SurfaceHeaderContext.Provider>
      ) : null}
    </>
  );
}

const originalFetch = globalThis.fetch;
let boots = 0;
const settle = (ms = 30) =>
  act(async () => void (await new Promise((done) => setTimeout(done, ms))));
const typed = (value: string) =>
  fireEvent.change(screen.getByLabelText('Add your locations', { selector: 'input' }), {
    target: { value },
  });

/** Load the page signed in, then open the editor. */
async function reloadAndEdit() {
  boots += 1;
  const services = new OxyServices({
    baseURL: `https://api-locations-${boots}.test.invalid`,
    enableCache: false,
    enableRetry: false,
  });
  const page = (editing: boolean) => (
    <OxyRuntimeProvider oxyServices={services} clientId="oxy_test_registered">
      <App editing={editing} />
    </OxyRuntimeProvider>
  );
  const view = render(page(false));
  await waitFor(() => expect(screen.getByTestId('viewer').textContent).toBe('ada'));
  await settle();
  view.rerender(page(true));
  return { edit: (editing: boolean) => view.rerender(page(editing)) };
}

/** The boot itself reads the profile once; only the editor's own read is held. */
async function reloadAndEditHeld() {
  const held = ownRead;
  let reads = 0;
  ownRead = () => {
    reads += 1;
    return reads === 1 ? Promise.resolve(json(PUBLIC)) : held();
  };
  await reloadAndEdit();
  await settle();
}

beforeEach(() => {
  jest.clearAllMocks();
  header = null;
  locations = [TESTVILLE];
  saved = [];
  ownRead = async () => ownProfile();
  globalThis.fetch = fetch as typeof globalThis.fetch;
  window.localStorage.clear();
  window.localStorage.setItem(
    AUTH_STATE_STORAGE_KEY,
    JSON.stringify({
      sessionId: 'sess-ada',
      userId: 'ada-id',
      deviceId: 'dev-1',
      deviceSecret: 'device-secret',
    }),
  );
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

it('lists the saved place after a reload, and saves it whole beside a new one', async () => {
  await reloadAndEdit();
  expect(await screen.findByText('Testville')).toBeTruthy();

  typed('Berlin');
  await act(async () => header?.primaryAction?.onPress());
  await settle();

  const { createdAt: _created, updatedAt: _updated, ...place } = TESTVILLE;
  expect(saved).toEqual([{ locations: [place, { id: expect.any(String), name: 'Berlin' }] }]);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("cannot save until it has the owner's own list", async () => {
  let answer: () => void = () => undefined;
  ownRead = () => new Promise((resolve) => (answer = () => resolve(ownProfile())));
  await reloadAndEditHeld();
  expect(screen.queryByText('Testville')).toBeNull();
  expect(screen.queryByLabelText('Add your locations', { selector: 'input' })).toBeNull();
  expect(header?.title).toBe('Locations');
  expect(header?.primaryAction?.disabled).toBe(true);
  await act(async () => header?.primaryAction?.onPress());
  expect(saved).toEqual([]);

  ownRead = async () => ownProfile();
  await act(async () => answer());
  expect(await screen.findByText('Testville')).toBeTruthy();
  expect(header?.primaryAction?.disabled).toBe(false);
});

it('says so, and offers to try again, when the list cannot be read', async () => {
  ownRead = async () => json({ message: 'boom', code: 'INTERNAL_ERROR' }, 500);
  await reloadAndEdit();
  // A refusal by the server is tried twice more before the person is told.
  expect(await screen.findByRole('alert', undefined, { timeout: 8000 })).toBeTruthy();
  expect(header?.primaryAction?.disabled).toBe(true);

  ownRead = async () => ownProfile();
  fireEvent.click(screen.getByText('Retry'));
  expect(await screen.findByText('Testville')).toBeTruthy();
});

it('starts from a list read again when the one it holds is old', async () => {
  const view = await reloadAndEdit();
  expect(await screen.findByText('Testville')).toBeTruthy();
  view.edit(false);

  // Another device adds a place while this page stays open.
  locations = [TESTVILLE, { id: 'location-2', name: 'Lisbon' }];
  const later = Date.now() + 2 * 60_000;
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => later);
  try {
    view.edit(true);
    expect(await screen.findByText('Lisbon')).toBeTruthy();
    typed('Berlin');
    await act(async () => header?.primaryAction?.onPress());
    await settle();
  } finally {
    clock.mockRestore();
  }
  expect(saved[0]?.locations?.map((place) => place.name)).toEqual([
    'Testville',
    'Lisbon',
    'Berlin',
  ]);
});
