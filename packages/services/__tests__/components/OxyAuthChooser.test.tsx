/**
 * `OxyAuthChooser` — the account switcher + sign-in/sign-up chooser
 * (extracted from `OxyAccountDialog`, no Dialog chrome).
 *
 * These tests isolate the RN binding over the headless `AccountDialogController`
 * (mocked): the chooser renders the correct view from `snapshot.view`, activates
 * a `principal acting as account` pair through `controller.activateContext`, and
 * auto-starts "Sign in with Oxy" on web when the sign-in entry is reached. The
 * controller's own state machine is unit-tested in `@oxy.so/core`.
 *
 * The switcher's rows come from the device DIRECTORY (ADR 0002), so the fixtures
 * here put the SAME organization under TWO people wherever the grouping matters:
 * that is the shape the flat list could not hold, and the one where "select the
 * row for this account" and "select the row for this person's route to this
 * account" stop being the same instruction.
 *
 * ONE PRIMARY ACTION (issue #691, Phase 5). The normal surface never presents a
 * menu of authentication methods:
 *  - the sign-in entry renders exactly one primary CTA, "Continue with Oxy";
 *  - the active request renders the route-appropriate primary surface (the QR
 *    plate, or a glyph for a route that lives on the phone) plus a status line
 *    derived ONLY from `snapshot.signIn.progress` — never a timed sequence;
 *  - every alternative (a QR from another device, getting Commons) stays behind "Having trouble?" until the user asks or
 *    `signIn.routeFailed` says the chosen route could not be carried out.
 *
 * Error-surfacing contract (owner mandate: NO error renders inline inside the
 * dialog): every failure of the account switch and the device flow fires a
 * Bloom `toast.error(...)` at the point of failure and paints NO inline
 * banner/text. (The email sign-in and sign-up screens report a wrong code or
 * password in place, next to the field — see `signIn/`.)
 */

import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { surfaces, toast } from '@oxy.so/bloom';
import type { DeviceDirectory } from '@oxy.so/contracts';
import type { AccountDialogSnapshot, SignInFlowState } from '@oxy.so/core/session';
import type { User } from '@oxy.so/core';
import { resolveActiveContext } from '@oxy.so/core/session';

const makeUser = (id: string, displayName: string): User =>
  ({ id, username: id, name: { displayName } }) as unknown as User;

interface ContextSpec {
  id: string;
  accountId: string;
  displayName: string;
  available?: boolean;
  /** The account's own Bloom preset, as the directory carries it (issue #961). */
  color?: string;
}

interface PrincipalSpec {
  id: string;
  userId: string;
  displayName: string;
  contexts: ContextSpec[];
}

/** A device directory built from a compact spec, with the wire shape verbatim. */
const makeDirectory = (
  principals: PrincipalSpec[],
  activeContextId: string | null,
): DeviceDirectory => ({
  deviceId: 'device-1',
  revision: 3,
  activeContextId,
  updatedAt: 1_720_000_000_000,
  principals: principals.map((principal, index) => ({
    id: principal.id,
    userId: principal.userId,
    authuser: index,
    user: {
      id: principal.userId,
      username: principal.userId,
      name: { displayName: principal.displayName },
    },
    contexts: principal.contexts.map((context) => ({
      id: context.id,
      accountId: context.accountId,
      kind:
        context.accountId === principal.userId ? ('personal' as const) : ('organization' as const),
      relationship: context.accountId === principal.userId ? ('self' as const) : ('owner' as const),
      account: {
        id: context.accountId,
        username: context.accountId,
        name: { displayName: context.displayName },
        color: context.color ?? null,
      },
      onDevice: true,
      available: context.available ?? true,
      active: context.id === activeContextId,
      lastUsedAt: null,
    })),
  })),
});

/** The one-person, one-account device — the ordinary case. */
const soloDirectory = (activeContextId: string | null = 'ctx-alice'): DeviceDirectory =>
  makeDirectory(
    [
      {
        id: 'p-alice',
        userId: 'a',
        displayName: 'Alice',
        contexts: [{ id: 'ctx-alice', accountId: 'a', displayName: 'Alice' }],
      },
    ],
    activeContextId,
  );

const IDLE_SIGN_IN: SignInFlowState = {
  phase: 'idle',
  authorizeCode: null,
  qrPayload: null,
  approvalUrl: null,
  expiresAt: null,
  error: null,
  route: null,
  routeFailed: false,
  pushSentAt: null,
  openedAt: null,
  progress: 'idle',
  failure: null,
  attempt: 0,
  inline: false,
};

/**
 * A distinct attempt identity per fixture. A failure is toasted once PER
 * ATTEMPT, per controller — and the controller double outlives each test — so a
 * fixture that reused an attempt would be deduped against an earlier test.
 */
let nextAttempt = 1;
const freshAttempt = (): number => nextAttempt++;

const makeSnapshot = (over?: Partial<AccountDialogSnapshot>): AccountDialogSnapshot => {
  const directory = over?.directory ?? null;
  return {
    view: 'accounts',
    backView: null,
    hasSession: true,
    directory,
    // Derived here rather than hand-set, so a fixture can never claim an active
    // context the directory it ships does not hold.
    activeContext: resolveActiveContext(directory),
    loading: false,
    error: null,
    activatingContextId: null,
    removingContextId: null,
    removingPrincipalId: null,
    signIn: IDLE_SIGN_IN,
    commonsAvailability: 'unknown',
    ...over,
    ...(over?.directory !== undefined
      ? { activeContext: resolveActiveContext(over.directory) }
      : {}),
  };
};

/** An active request on the `qr` view, with a live device-flow session. */
const requestSnapshot = (
  signIn: Partial<SignInFlowState>,
  over?: Partial<AccountDialogSnapshot>,
): AccountDialogSnapshot =>
  makeSnapshot({
    view: 'qr',
    signIn: {
      ...IDLE_SIGN_IN,
      phase: 'waiting',
      authorizeCode: 'CODE',
      qrPayload: 'oxycommons://approve?code=CODE',
      expiresAt: Date.now() + 60_000,
      progress: 'awaiting-approval',
      ...signIn,
    },
    ...over,
  });

/** Every button currently on screen, in DOM order, by its visible label. */
const buttonLabels = (): (string | null)[] =>
  screen.getAllByRole('button').map((button) => button.textContent);

let snapshot = makeSnapshot();
const controller = {
  subscribe: jest.fn((_l: () => void) => () => undefined),
  getSnapshot: () => snapshot,
  activateContext: jest.fn(async (_contextId: string) => true),
  // The controller's real rule, over this double's own parts, so the tests
  // below drive the chooser through the same decisions the controller makes.
  chooseContext: jest.fn(async (contextId: string) => {
    if (controller.isDeviceMutationInFlight()) return 'busy' as const;
    if (!snapshot.hasSession) {
      await controller.signInWithOxy();
      return 'signing-in' as const;
    }
    if (contextId === snapshot.activeContext?.contextId) return 'current' as const;
    return (await controller.activateContext(contextId))
      ? ('switched' as const)
      : ('failed' as const);
  }),
  signOutContext: jest.fn(async () => true),
  signOutPrincipal: jest.fn(async () => true),
  add: jest.fn(),
  startSignup: jest.fn(),
  showQr: jest.fn(),
  retrySignIn: jest.fn(),
  isDeviceMutationInFlight: jest.fn(() => false),
  runDeviceMutation: jest.fn(async (operation: () => Promise<unknown>) => ({
    ran: true as const,
    value: await operation(),
  })),
  signInWithOxy: jest.fn(),
  setView: jest.fn(),
  cancelSignIn: jest.fn(),
};

const openAvatarPicker = jest.fn();
const closeAccountDialog = jest.fn();
const showBottomSheet = jest.fn();
const logout = jest.fn(
  async (): Promise<{ status: 'signed-out' } | { status: 'failed'; error: unknown }> => ({
    status: 'signed-out',
  }),
);
/** `null` reproduces `sessionMode: 'identity'`, where no controller is built. */
let mockController: typeof controller | null = controller;

/**
 * The signed-in account, as `useOxy()` reports it.
 *
 * The hero renders from THIS and not from a directory row: it is the one account
 * this client holds a full profile for, so it keeps its real email and accent
 * while the rows below it show only what the directory carries.
 */
let mockUser: User | null = makeUser('a', 'Alice');

jest.mock('../../src/ui/context/oxyRuntimeContext', () => ({
  __esModule: true,
  useOxy: () => ({
    accountDialogController: mockController,
    isAccountDialogOpen: true,
    closeAccountDialog,
    showBottomSheet,
    logout,
    logoutAll: jest.fn(async () => undefined),
    openAvatarPicker,
    user: mockUser,
    oxyServices: { assets: { publicUrl: (id: string) => `https://cdn/${id}` } },
  }),
}));

// Resolve REAL copy from the shipped dictionaries rather than stubbing `t` to a
// blank string: every view renders `t(key)` with no inline English fallback, so
// a key that is missing (or renamed) surfaces here as its raw dotted path and
// fails the assertions below.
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

jest.mock('../../src/ui/components/QRCode', () => ({
  __esModule: true,
  QRCode: ({ value }: { value: string }) =>
    require('react').createElement('span', { 'data-testid': 'qrcode' }, value),
}));

// The two environment gate probes, toggled per test.
const isWebBrowserMock = jest.fn(() => true);
jest.mock('../../src/ui/utils/isWebBrowser', () => ({
  __esModule: true,
  isWebBrowser: () => isWebBrowserMock(),
}));

import OxyAuthChooser from '../../src/ui/components/OxyAuthChooser';
import { registerAccountDialogConsumerHooks } from '../../src/ui/navigation/accountDialogManager';

describe('OxyAuthChooser', () => {
  afterEach(() => {
    registerAccountDialogConsumerHooks(null);
  });
  beforeEach(() => {
    snapshot = makeSnapshot();
    mockController = controller;
    jest.clearAllMocks();
    // `clearAllMocks` clears recorded calls but does NOT drain a queued
    // `mockImplementationOnce`. The failed-activation test queues one; if its
    // click does not reach `activateContext` the one-shot survives into the NEXT
    // test, which then takes the failure branch and never runs the success side
    // effects. Restore the default implementations explicitly so no test
    // inherits another test's one-shot.
    mockUser = makeUser('a', 'Alice');
    controller.activateContext.mockReset();
    controller.activateContext.mockImplementation(async () => true);
    controller.signOutContext.mockReset();
    controller.signOutContext.mockImplementation(async () => true);
    controller.signOutPrincipal.mockReset();
    controller.signOutPrincipal.mockImplementation(async () => true);
    controller.isDeviceMutationInFlight.mockReturnValue(false);
    logout.mockResolvedValue({ status: 'signed-out' });
    surfaces.confirm.mockReset();
    surfaces.confirm.mockResolvedValue(true);
    isWebBrowserMock.mockReturnValue(true);
  });

  it('renders NOTHING without a controller (sessionMode: "identity" has no account dialog)', () => {
    mockController = null;
    snapshot = makeSnapshot({ view: 'signin' });

    const { container } = render(<OxyAuthChooser />);

    expect(container.innerHTML).toBe('');
    expect(screen.queryByTestId('continue-with-oxy')).toBeNull();
  });

  it("draws no account menu signed in: the accounts view is the sign-in panel (the menu is Bloom's OxyAccountMenu)", () => {
    snapshot = makeSnapshot({ view: 'accounts', directory: soloDirectory() });
    isWebBrowserMock.mockReturnValue(false);

    render(<OxyAuthChooser />);

    expect(screen.queryByRole('button', { name: 'Switch account' })).toBeNull();
    expect(screen.queryByText('Oxy storage')).toBeNull();
    expect(screen.getByTestId('continue-with-oxy')).toBeTruthy();
  });

  it('never renders the account menu without a signed-in account — the sign-in entry stands in', () => {
    // OxyHQ/oxy#1375: signed out, the sheet showed "Switch account … Sign out".
    // Whatever the controller's view says, no account means no account menu.
    mockUser = null;
    snapshot = makeSnapshot({ view: 'accounts' });
    isWebBrowserMock.mockReturnValue(false);

    render(<OxyAuthChooser />);

    expect(screen.queryByRole('button', { name: 'Switch account' })).toBeNull();
    expect(screen.queryByText('Sign out')).toBeNull();
    expect(screen.getByTestId('continue-with-oxy')).toBeTruthy();
  });

  it('does not render an inline error banner in the accounts or sign-in views (errors go to toasts)', () => {
    isWebBrowserMock.mockReturnValue(false); // stay on signin, no auto-start to qr
    snapshot = makeSnapshot({ view: 'signin', error: 'Something went wrong.' });

    render(<OxyAuthChooser />);

    // A `snapshot.error` no longer paints an inline banner anywhere — the
    // account-switch failure it represents is surfaced as a toast at the call site.
    expect(screen.queryByText('Something went wrong.')).toBeNull();
  });

  describe('active request — one surface per route', () => {
    it('shows "Preparing request" while the route is still being resolved — never a guessed QR', () => {
      snapshot = requestSnapshot({ route: null, progress: 'preparing', phase: 'starting' });
      render(<OxyAuthChooser />);

      expect(screen.getByTestId('signin-progress').textContent).toBe('Preparing request');
      // The payload exists, but presenting it before Oxy chose the route would be
      // guessing — and would flash-then-replace once the real route lands.
      expect(screen.queryByTestId('qrcode')).toBeNull();
    });

    it('renders the QR plate for the qr route', () => {
      snapshot = requestSnapshot({ route: 'qr' });
      render(<OxyAuthChooser />);

      expect(screen.getByTestId('qrcode')).toBeTruthy();
      expect(screen.getByTestId('signin-progress').textContent).toBe(
        'Scan with Commons on your phone',
      );
    });

    it('renders the delivered-to-Commons surface for the await-push route — no QR', () => {
      snapshot = requestSnapshot({ route: 'await-push', progress: 'delivered-to-commons' });
      render(<OxyAuthChooser />);

      expect(screen.queryByTestId('qrcode')).toBeNull();
      expect(screen.getByTestId('signin-progress').textContent).toBe('Check Commons on your phone');
    });

    it('renders the hand-off surface for the open-commons route — no QR', () => {
      snapshot = requestSnapshot({ route: 'open-commons' });
      render(<OxyAuthChooser />);

      expect(screen.queryByTestId('qrcode')).toBeNull();
      expect(screen.getByTestId('signin-progress').textContent).toBe('Continue in Commons');
    });

    it('replaces the route surface with the confirmation ladder once the request is authorized', () => {
      snapshot = requestSnapshot({
        route: 'qr',
        phase: 'authorized',
        progress: 'confirming-identity',
      });
      render(<OxyAuthChooser />);

      expect(screen.queryByTestId('qrcode')).toBeNull();
      expect(screen.getByTestId('signin-progress').textContent).toBe('Confirming identity');
    });

    it('shows the terminal "Identity confirmed" frame', () => {
      snapshot = requestSnapshot({ phase: 'completed', progress: 'identity-confirmed' });
      render(<OxyAuthChooser />);

      expect(screen.getByTestId('signin-progress').textContent).toBe('Identity confirmed');
    });

    it('keeps the alternatives hidden while the chosen route is working', () => {
      snapshot = requestSnapshot({ route: 'qr' });
      render(<OxyAuthChooser />);

      expect(buttonLabels()).toEqual(['New to Oxy? Create one', 'Having trouble?']);
      expect(screen.queryByTestId('get-commons-link')).toBeNull();
    });

    it('advances the progress line ONLY with the snapshot — never on a timer', () => {
      jest.useFakeTimers();
      try {
        let notify: (() => void) | null = null;
        controller.subscribe.mockImplementationOnce((listener: () => void) => {
          notify = listener;
          return () => undefined;
        });
        snapshot = requestSnapshot({ route: 'await-push', progress: 'delivered-to-commons' });
        render(<OxyAuthChooser />);
        expect(screen.getByTestId('signin-progress').textContent).toBe(
          'Check Commons on your phone',
        );

        // A full minute of wall clock with no new fact changes nothing.
        act(() => {
          jest.advanceTimersByTime(60_000);
        });
        expect(screen.getByTestId('signin-progress').textContent).toBe(
          'Check Commons on your phone',
        );

        // A real signal (the approver reported `openedAt`) is what moves it.
        snapshot = requestSnapshot({
          route: 'await-push',
          openedAt: '2026-07-27T10:00:00.000Z',
          pushSentAt: '2026-07-27T09:59:00.000Z',
          progress: 'opened-in-commons',
        });
        act(() => notify?.());
        expect(screen.getByTestId('signin-progress').textContent).toBe('Opened in Commons');
      } finally {
        jest.useRealTimers();
      }
    });

    it('reveals the fallback affordance without a tap when the chosen route failed', () => {
      snapshot = requestSnapshot({ route: 'open-commons', routeFailed: true });
      render(<OxyAuthChooser />);

      // No "Having trouble?" gate any more — the alternatives ARE the content.
      expect(screen.queryByRole('button', { name: 'Having trouble?' })).toBeNull();
      expect(screen.getByTestId('scan-qr-link')).toBeTruthy();
      expect(screen.getByTestId('get-commons-link')).toBeTruthy();
    });

    it('leads with "Get Commons" — the genuine primary route — when Commons is not installed', () => {
      isWebBrowserMock.mockReturnValue(false);
      snapshot = requestSnapshot({ route: 'qr' }, { commonsAvailability: 'unavailable' });
      render(<OxyAuthChooser />);

      expect(screen.getByTestId('get-commons-button')).toBeTruthy();
      // A same-device QR would be a dead end, so it is demoted behind the
      // disclosure rather than shown next to the acquisition CTA.
      expect(screen.queryByTestId('qrcode')).toBeNull();
      expect(screen.queryByTestId('show-qr-anyway-link')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Having trouble?' }));
      fireEvent.click(screen.getByTestId('show-qr-anyway-link'));

      expect(screen.getByTestId('qrcode')).toBeTruthy();
    });

    it('toasts a sign-in device-flow failure, localized from its reason, instead of rendering inline error copy', async () => {
      snapshot = requestSnapshot({
        phase: 'error',
        authorizeCode: null,
        qrPayload: null,
        approvalUrl: null,
        expiresAt: null,
        error: 'Authorization was denied.',
        failure: 'denied',
        attempt: freshAttempt(),
        progress: 'idle',
      });

      render(<OxyAuthChooser />);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Sign-in was declined in Commons.'),
      );
      expect(toast.error).toHaveBeenCalledTimes(1);
      // Neither the copy nor the controller's raw, English diagnostic is painted.
      expect(screen.queryByText('Sign-in was declined in Commons.')).toBeNull();
      expect(screen.queryByText('Authorization was denied.')).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      // A failed request has nothing behind a disclosure: "Try again" is the way on.
      expect(screen.queryByRole('button', { name: 'Having trouble?' })).toBeNull();
    });

    it('toasts the SAME sign-in error only once even if the controller re-notifies (deduped)', async () => {
      // Capture the controller listener the chooser registers so we can replay a
      // notification carrying the same error — it must NOT re-toast.
      let notify: (() => void) | null = null;
      controller.subscribe.mockImplementationOnce((listener: () => void) => {
        notify = listener;
        return () => undefined;
      });
      snapshot = requestSnapshot({
        phase: 'error',
        authorizeCode: null,
        qrPayload: null,
        approvalUrl: null,
        expiresAt: null,
        error: 'Session expired. Please try again.',
        failure: 'expired',
        attempt: freshAttempt(),
        progress: 'idle',
      });

      const { unmount } = render(<OxyAuthChooser />);
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));

      // Re-notify with the identical failure — deduped, no second toast.
      act(() => notify?.());
      expect(toast.error).toHaveBeenCalledTimes(1);

      // Remounting on the same failed attempt is not a second failure either.
      unmount();
      render(<OxyAuthChooser />);
      expect(toast.error).toHaveBeenCalledTimes(1);
    });

    it('toasts a NEW attempt that fails with the same message again', async () => {
      let notify: (() => void) | null = null;
      controller.subscribe.mockImplementationOnce((listener: () => void) => {
        notify = listener;
        return () => undefined;
      });
      const failed = (attempt: number) =>
        requestSnapshot({
          phase: 'error',
          authorizeCode: null,
          qrPayload: null,
          approvalUrl: null,
          expiresAt: null,
          error: 'network down',
          failure: 'network',
          attempt,
          progress: 'idle',
        });
      snapshot = failed(freshAttempt());
      render(<OxyAuthChooser />);
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));

      snapshot = failed(freshAttempt());
      act(() => notify?.());

      expect(toast.error).toHaveBeenCalledTimes(2);
      expect(toast.error).toHaveBeenLastCalledWith(
        "Couldn't reach Oxy. Check your connection and try again.",
      );
    });

    it('"Try again" repeats the attempt the user chose, rather than always showing a QR', () => {
      snapshot = requestSnapshot({
        phase: 'error',
        authorizeCode: null,
        qrPayload: null,
        approvalUrl: null,
        expiresAt: null,
        failure: 'network',
        attempt: freshAttempt(),
        progress: 'idle',
      });
      render(<OxyAuthChooser />);

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

      expect(controller.retrySignIn).toHaveBeenCalledTimes(1);
      expect(controller.showQr).not.toHaveBeenCalled();
    });
  });

  describe('signup view', () => {
    it('creates the account right here: a username first, with Commons as the alternative', () => {
      snapshot = makeSnapshot({ view: 'signup' });
      render(<OxyAuthChooser />);

      expect(screen.getByTestId('signup-username')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Create it in Commons instead' })).toBeTruthy();
    });

    it('is the same on native', () => {
      isWebBrowserMock.mockReturnValue(false);
      snapshot = makeSnapshot({ view: 'signup' });
      render(<OxyAuthChooser />);

      expect(screen.getByTestId('signup-username')).toBeTruthy();
    });

    it('goes back to signing in', () => {
      snapshot = makeSnapshot({ view: 'signup' });
      render(<OxyAuthChooser />);

      fireEvent.click(screen.getByTestId('back-to-sign-in'));
      expect(controller.setView).toHaveBeenCalledWith('signin');
    });
  });
});

describe('add-account and signup with the real controller', () => {
  afterEach(() => registerAccountDialogConsumerHooks(null));

  it('reaches signup from the add view and can return', () => {
    const {
      AccountDialogController,
    } = require('../../../core/src/session/accountDialogController');
    const real = new AccountDialogController({
      oxyServices: { session: { accessToken: 'test-bearer' } },
      sessionClient: { getDirectory: () => soloDirectory() },
    });
    mockController = real;
    mockUser = makeUser('a', 'Alice');
    const onComplete = jest.fn();

    render(<OxyAuthChooser onComplete={onComplete} />);
    act(() => {
      real.add();
    });
    expect(onComplete).not.toHaveBeenCalled();
    expect(real.getSnapshot().view).toBe('add');

    fireEvent.click(screen.getByTestId('create-account-link'));
    expect(real.getSnapshot().view).toBe('signup');
    expect(screen.getByTestId('signup-username')).toBeTruthy();
    act(() => {
      expect(real.back()).toBe(true);
    });
    expect(real.getSnapshot().view).toBe('add');
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
  });
});
