/**
 * `/authorize?token=…` — the retired device-flow lane (security audit H2).
 *
 * A `token` is the SECRET a requester chose at `POST /auth/session/create` and
 * later claims the session with. A link carrying one is therefore somebody
 * else's request: the page used to approve it with the visitor's bearer in one
 * click (in the light `'sign-in'` presentation for an official app), and the
 * link's author then claimed a session on the visitor's account.
 *
 * What is pinned here: whatever the session state and whatever else the query
 * carries, the page shows the refusal surface and does NO work — no status
 * read, no approval POST, no cancel, no consent surface, no sign-in hop. The
 * fetch stub answers as permissively as the old server did (a pending request
 * for an official app; approval succeeds), so a leak back into the old lane
 * would approve and be impossible to mistake for a pass. Device sign-ins are
 * approved on `/device` only (see `device-page.test.tsx`).
 */
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createServicesMock } from '@/lib/__tests__/setup-services-mock';
import enDict from '@/lib/i18n/locales/en';

const ATTACKER_TOKEN = 'attacker-chosen-session-token-0123456789abcdef';

function enCopy(key: string): string {
  let node: unknown = enDict;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return key;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : key;
}

const TITLE_KEY = 'authorize.tokenLinkRetiredTitle';
const DESC_KEY = 'authorize.tokenLinkRetiredDesc';

const NATE_CONTEXT = {
  contextId: 'ctx-1',
  accountId: 'ctx-1',
  subject: { accountId: 'ctx-1' },
  displayName: 'Nate',
  handle: 'nate',
  avatarUrl: undefined,
  color: null,
  isActive: true,
  isDelegated: false,
  canActivate: true,
};

let signedIn = true;

const oxyServices = {
  session: {
    get accessToken() {
      return signedIn ? 'victim-bearer' : null;
    },
  },
  auth: { commons: { start: mock(async () => ({})) } },
};

function installMocks(): void {
  mock.module('@oxy.so/services', () =>
    createServicesMock({
      useOxy: () => ({
        user: signedIn ? { id: 'ctx-1', username: 'nate' } : null,
        oxyServices,
        isAuthResolved: true,
        isAuthenticated: signedIn,
      }),
      useDeviceSwitcher: () => ({
        isLoading: false,
        activeContext: signedIn ? NATE_CONTEXT : null,
        principals: signedIn
          ? [
              {
                principalId: 'p-ctx-1',
                displayName: 'Nate',
                handle: 'nate',
                avatarUrl: undefined,
                color: null,
                isActive: true,
                contexts: [NATE_CONTEXT],
              },
            ]
          : [],
        activatingContextId: null,
        removingContextId: null,
        removingPrincipalId: null,
        activateContext: async () => true,
        signOutContext: async () => false,
        signOutPrincipal: async () => false,
      }),
      OxyConsentScreen: () => React.createElement('div', { 'data-testid': 'consent-screen' }),
      OxySignInRequestSurface: () =>
        React.createElement('div', { 'data-testid': 'signin-request-surface' }),
    }),
  );
}

installMocks();

const { AuthorizePage } = await import('@/src/pages/authorize');

/** The old server's answers: a pending request for an official app, approvable. */
const fetchMock = mock(async (input: RequestInfo | URL, _init?: RequestInit) => {
  const url = String(input);
  if (url.includes('/session/status/')) {
    return new Response(
      JSON.stringify({
        data: {
          status: 'pending',
          authorized: false,
          application: {
            id: 'app-accounts',
            name: 'Oxy Accounts',
            type: 'first_party',
            isOfficial: true,
            isInternal: true,
            scopes: [],
          },
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  return new Response(JSON.stringify({ data: { success: true } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
});

async function renderAuthorize(params: Record<string, string>) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[`/authorize?${new URLSearchParams(params).toString()}`]}>
        <Routes>
          <Route path="/authorize" element={<AuthorizePage />} />
          <Route path="/login" element={<div data-testid="login-page" />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    for (let i = 0; i < 25; i += 1) await Promise.resolve();
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function expectRefusedWithoutWork(container: HTMLElement): void {
  const text = container.textContent ?? '';
  expect(text).toContain(enCopy(TITLE_KEY));
  expect(text).toContain(enCopy(DESC_KEY));
  // No work at all: no status read, no approval, no cancel, no client lookup.
  expect(fetchMock).not.toHaveBeenCalled();
  expect(oxyServices.auth.commons.start).not.toHaveBeenCalled();
  // No surface that could lead to an approval, and no sign-in hop carrying it.
  expect(container.querySelector("[data-testid='consent-screen']")).toBeNull();
  expect(container.querySelector("[data-testid='login-page']")).toBeNull();
  expect(container.querySelector("[data-testid='signin-request-surface']")).toBeNull();
}

describe('AuthorizePage — a device-flow ?token= link', () => {
  beforeEach(() => {
    installMocks();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    fetchMock.mockClear();
    oxyServices.auth.commons.start.mockClear();
    signedIn = true;
  });

  afterEach(() => {
    signedIn = true;
  });

  test('the refusal copy is a real string, not a missing key', () => {
    expect(enCopy(TITLE_KEY)).not.toBe(TITLE_KEY);
    expect(enCopy(DESC_KEY)).not.toBe(DESC_KEY);
  });

  test('a signed-in visitor cannot approve the link: refused, nothing sent', async () => {
    const { container, unmount } = await renderAuthorize({ token: ATTACKER_TOKEN });
    expectRefusedWithoutWork(container);
    unmount();
  });

  test('a token alongside OAuth parameters is refused the same way', async () => {
    const { container, unmount } = await renderAuthorize({
      token: ATTACKER_TOKEN,
      client_id: 'oxy_dk_test_client',
      redirect_uri: 'https://app.example/cb',
      code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      code_challenge_method: 'S256',
      state: 's',
    });
    expectRefusedWithoutWork(container);
    unmount();
  });

  test('with no session it does not send the visitor to sign in to approve it later', async () => {
    signedIn = false;
    const { container, unmount } = await renderAuthorize({ token: ATTACKER_TOKEN });
    expectRefusedWithoutWork(container);
    unmount();
  });

  test('a status in the query does not revive the lane', async () => {
    const { container, unmount } = await renderAuthorize({
      token: ATTACKER_TOKEN,
      status: 'pending',
    });
    expectRefusedWithoutWork(container);
    unmount();
  });
});
