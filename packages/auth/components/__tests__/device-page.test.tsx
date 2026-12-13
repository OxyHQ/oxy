/**
 * DevicePage — approving a device sign-in (`codea login`) in a normal tab.
 *
 * The page adopts a request a device already created, keyed on its PUBLIC
 * code. What these cases pin is the part a regression would make dangerous:
 * a code is a handle anyone can mint for their OWN request, so a signed-in
 * victim opening an attacker's link must never approve it by reflex. The
 * authorize-code POST fires only from an explicit Allow press, after an
 * un-defaulted acknowledgement, at most once — and nothing at all happens for
 * a code that is malformed, expired, or opened with no session.
 *
 * `OxyConsentScreen` is stubbed to the two buttons and the error line this page
 * drives (its own rendering is tested in @oxy.so/services); the stub honours
 * `busy` and `allowDisabled` the way the real component does, so the gating
 * asserted here is the page's.
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { createServicesMock, defaultDeviceSwitcher } from '@/lib/__tests__/setup-services-mock';

const CODE = '0123456789abcdef0123456789abcdef';

function pendingApproval(overrides: Record<string, unknown> = {}) {
  return {
    application: { id: 'app-codea', name: 'Alia Codea CLI' },
    scopes: ['openid', 'profile'],
    originVerified: false,
    expiresAt: Date.now() + 300_000,
    status: 'pending',
    ...overrides,
  };
}

const getCommonsApprovalInfo = mock(async (_code: string) => pendingApproval());
const denyCommonsSignIn = mock(async (_code: string) => ({ success: true }));
let accessToken: string | null = 'access-token-for-nate';
const getAccessToken = mock(() => accessToken);
let isAuthenticated = true;

// STABLE across renders, as in the real SDK: a fresh object per `useOxy()` call
// would re-run the page's `useEffect([code, oxyServices])` on every render.
const stableOxyServices = {
  auth: { commons: { approvalInfo: getCommonsApprovalInfo, deny: denyCommonsSignIn } },
  session: {
    get accessToken() {
      return getAccessToken();
    },
  },
};
const stableUser = { id: 'u1', username: 'nate', name: { displayName: 'Nate' } };

mock.module('@oxy.so/services', () =>
  createServicesMock({
    useOxy: () => ({
      oxyServices: stableOxyServices,
      user: isAuthenticated ? stableUser : null,
      isAuthResolved: true,
      isAuthenticated,
    }),
    useDeviceSwitcher: defaultDeviceSwitcher,
    OxyConsentScreen: (props: Record<string, unknown>) => {
      const busy = props.busy === true;
      return React.createElement(
        'div',
        { 'data-testid': 'approval-surface', 'data-mode': props.mode },
        React.createElement(
          'button',
          {
            'data-testid': 'consent-allow',
            disabled: busy || props.allowDisabled === true,
            onClick: () => void (props.onAllow as () => unknown)(),
          },
          'Allow',
        ),
        React.createElement(
          'button',
          {
            'data-testid': 'consent-deny',
            disabled: busy,
            onClick: () => (props.onDeny as () => void)(),
          },
          'Deny',
        ),
        typeof props.error === 'string'
          ? React.createElement('p', { 'data-testid': 'consent-error' }, props.error)
          : null,
      );
    },
  }),
);

const { DevicePage } = await import('@/src/pages/device');

function LocationProbe() {
  const location = useLocation();
  return React.createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  );
}

function renderPage(query = `user_code=${CODE}`): {
  container: HTMLDivElement;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[`/device?${query}`]}>
        <Routes>
          <Route path="/device" element={<DevicePage />} />
          <Route path="/login" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

const byTestId = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;

function click(element: Element | null | undefined): void {
  act(() => {
    element?.dispatchEvent(new (window.MouseEvent || Event)('click', { bubbles: true }));
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('DevicePage', () => {
  beforeEach(() => {
    getCommonsApprovalInfo.mockClear();
    getCommonsApprovalInfo.mockImplementation(async () => pendingApproval());
    denyCommonsSignIn.mockClear();
    getAccessToken.mockClear();
    accessToken = 'access-token-for-nate';
    isAuthenticated = true;
    globalThis.fetch = mock(
      async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    ) as unknown as typeof fetch;
  });

  test('own device sign-in uses sign-in presentation; external applications retain consent', async () => {
    for (const [type, mode] of [
      ['first_party', 'sign-in'],
      ['third_party', 'consent'],
    ]) {
      getCommonsApprovalInfo.mockImplementation(async () =>
        pendingApproval({
          application: { id: 'app', name: 'Example', type },
        }),
      );
      const { container, unmount } = renderPage();
      await flush();
      expect(byTestId(container, 'approval-surface')?.getAttribute('data-mode')).toBe(mode);
      expect(globalThis.fetch).not.toHaveBeenCalled();
      unmount();
    }
  });

  // `/device` is the ONLY place a device sign-in is approved (`/authorize`
  // refuses `?token=`), so first-party "direct sign-in" (issue #2477) must never
  // reach it: the most-trusted request there is — an official app whose origin
  // the server verified — still waits for the un-defaulted acknowledgement and
  // shows the comparison code. Without that, opening a link would be enough to
  // hand its author a session (login CSRF).
  test('an official, origin-verified request is never approved without the acknowledgement and the code', async () => {
    getCommonsApprovalInfo.mockImplementation(async () =>
      pendingApproval({
        application: { id: 'app', name: 'Oxy Accounts', type: 'first_party', isOfficial: true },
        originVerified: true,
      }),
    );
    const { container, unmount } = renderPage();
    await flush();
    await flush();

    expect(byTestId(container, 'approval-surface')?.getAttribute('data-mode')).toBe('sign-in');
    expect(byTestId(container, 'device-code')?.textContent).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    const ack = container.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    expect(ack?.checked).toBe(false);
    expect(byTestId(container, 'consent-allow')?.disabled).toBe(true);

    click(byTestId(container, 'consent-allow'));
    await flush();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    unmount();
  });

  test('a missing or malformed code asks for the code and sends no request at all', async () => {
    // `?code=` is the old name, and deliberately NOT read: the SDK's cold boot
    // consumes any `?code=` as an OAuth return and strips it (see device.tsx).
    for (const query of [
      '',
      `code=${CODE}`,
      'user_code=CODE123',
      `user_code=${CODE.toUpperCase()}`,
      `user_code=${CODE}0`,
      'user_code=BCDF-234O',
    ]) {
      const { container, unmount } = renderPage(query);
      await flush();
      expect(container.textContent).toMatch(/enter the code/i);
      expect(byTestId(container, 'device-code-input')).not.toBeNull();
      unmount();
    }
    expect(getCommonsApprovalInfo).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('the short code from the link is read in any case, with or without its hyphen', async () => {
    for (const query of ['user_code=BCDF-2345', 'user_code=bcdf2345', 'user_code=bcdf%202345']) {
      getCommonsApprovalInfo.mockClear();
      const { container, unmount } = renderPage(query);
      await flush();
      expect(getCommonsApprovalInfo).toHaveBeenCalledWith('BCDF-2345');
      // The page prints the code the device prints.
      expect(byTestId(container, 'device-code')?.textContent).toBe('BCDF-2345');
      unmount();
    }
  });

  test('a short code is approved by that code, once, with the bearer', async () => {
    const { container, unmount } = renderPage('user_code=bcdf-2345');
    await flush();
    act(() => {
      (container.querySelector('input[type="checkbox"]') as HTMLInputElement | null)?.click();
    });
    await flush();
    click(byTestId(container, 'consent-allow'));
    await flush();

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [url] = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock
      .calls[0] as [string, RequestInit];
    expect(url).toContain('/session/authorize-code/BCDF-2345');
    expect(container.textContent).toMatch(/you're signed in/i);
    unmount();
  });

  test('the code typed in is formatted XXXX-XXXX and, once valid, opens its request', async () => {
    const { container, unmount } = renderPage('');
    await flush();
    const input = byTestId(container, 'device-code-input') as unknown as HTMLInputElement;
    const type = (value: string) =>
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const submit = () =>
      act(() => {
        input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });

    type('bcdf 23');
    expect(input.value).toBe('BCDF-23');
    submit();
    await flush();
    expect(byTestId(container, 'device-code-invalid')).not.toBeNull();
    expect(getCommonsApprovalInfo).not.toHaveBeenCalled();

    type('bcdf2345');
    expect(input.value).toBe('BCDF-2345');
    submit();
    await flush();
    expect(getCommonsApprovalInfo).toHaveBeenCalledWith('BCDF-2345');
    expect(byTestId(container, 'device-code')?.textContent).toBe('BCDF-2345');
    unmount();
  });

  test('an expired or used request is reported and offers nothing to approve', async () => {
    getCommonsApprovalInfo.mockImplementation(async () => pendingApproval({ status: 'expired' }));
    const { container, unmount } = renderPage();
    await flush();

    expect(container.textContent).toMatch(/can't be used/i);
    expect(byTestId(container, 'consent-allow')).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    unmount();
  });

  test('a lookup that fails shows readable copy, never a raw translation key', async () => {
    getCommonsApprovalInfo.mockImplementation(async () => {
      throw new Error('404');
    });
    const { container, unmount } = renderPage();
    await flush();

    expect(container.textContent).toMatch(/could not be found/i);
    expect(container.textContent).not.toMatch(/device\.[a-zA-Z]/);
    expect(byTestId(container, 'consent-allow')).toBeNull();
    unmount();
  });

  test('with no session it sends the person to sign in, carrying the code back', async () => {
    isAuthenticated = false;
    accessToken = null;
    const { container, unmount } = renderPage();
    await flush();

    const location = byTestId(container, 'location')?.textContent ?? '';
    expect(location.startsWith('/login?')).toBe(true);
    expect(new URLSearchParams(location.slice('/login'.length)).get('user_code')).toBe(CODE);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    unmount();
  });

  test('Allow is inert until the un-defaulted acknowledgement is checked, then posts exactly once with the bearer', async () => {
    const { container, unmount } = renderPage();
    await flush();

    // The comparison code is shown so it can be checked against the device's
    // own: the first eight characters, grouped, never the whole handle.
    expect(byTestId(container, 'device-code')?.textContent).toBe('0123-4567');
    // A CLI sends no Origin, so the unverified alarm wording applies.
    expect(container.textContent).toMatch(/couldn't verify where this request came from/i);

    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    expect(checkbox?.checked).toBe(false);
    expect(byTestId(container, 'consent-allow')?.disabled).toBe(true);
    click(byTestId(container, 'consent-allow'));
    await flush();
    expect(globalThis.fetch).not.toHaveBeenCalled();

    act(() => {
      checkbox?.click();
    });
    await flush();
    expect(byTestId(container, 'consent-allow')?.disabled).toBe(false);

    // Two presses in the same tick: the in-flight guard lets one through.
    act(() => {
      const allow = byTestId(container, 'consent-allow');
      allow?.dispatchEvent(new (window.MouseEvent || Event)('click', { bubbles: true }));
      allow?.dispatchEvent(new (window.MouseEvent || Event)('click', { bubbles: true }));
    });
    await flush();

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock
      .calls[0] as [string, RequestInit];
    expect(url).toContain(`/session/authorize-code/${CODE}`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer access-token-for-nate',
    );
    expect(container.textContent).toMatch(/you're signed in/i);
    unmount();
  });

  test('a failed approval surfaces the error and can be retried', async () => {
    globalThis.fetch = mock(
      async () =>
        new Response(JSON.stringify({ message: 'Request already used' }), { status: 409 }),
    ) as unknown as typeof fetch;
    const { container, unmount } = renderPage();
    await flush();
    act(() => {
      (container.querySelector('input[type="checkbox"]') as HTMLInputElement | null)?.click();
    });
    await flush();

    click(byTestId(container, 'consent-allow'));
    await flush();
    // The page's words, never the server's English `message`.
    expect(byTestId(container, 'consent-error')?.textContent).toBe(
      'Could not complete sign-in. Start it again on your device.',
    );
    expect(container.textContent).not.toMatch(/you're signed in/i);

    click(byTestId(container, 'consent-allow'));
    await flush();
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    unmount();
  });

  test('Deny declines the request and never posts an approval', async () => {
    const { container, unmount } = renderPage();
    await flush();

    click(byTestId(container, 'consent-deny'));
    await flush();

    expect(denyCommonsSignIn).toHaveBeenCalledTimes(1);
    expect(denyCommonsSignIn.mock.calls[0]?.[0]).toBe(CODE);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/sign-in declined/i);
    unmount();
  });
});
