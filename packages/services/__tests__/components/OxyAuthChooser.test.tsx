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
import { Linking, Platform } from 'react-native';
import * as Reanimated from 'react-native-reanimated';
import { surfaces, toast } from '@oxy.so/bloom';
import type { DeviceDirectory } from '@oxy.so/contracts';
import type { AccountDialogSnapshot, SignInFlowState } from '@oxy.so/core/session';
import type { User, AccountStorageUsageResponse } from '@oxy.so/core';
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

// The account menu wires `useAccountStorageUsage()` (a record read) for its
// storage block — stub the read so the hook is inert in these RN-binding tests
// (the storage block then renders its "unavailable" placeholder).
let mockStorageUsage: AccountStorageUsageResponse | undefined;
jest.mock('../../src/ui/hooks/queries/useServicesQueries', () => ({
  __esModule: true,
  useAccountStorageUsage: () => ({ value: mockStorageUsage, isLoading: false, isFetching: false }),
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
    mockStorageUsage = undefined;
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

  it.each(['web', 'android', 'ios', 'macos'])('tracks the switcher animation on %s', (platform) => {
    const original = Platform.OS;
    const animated = jest.spyOn(Reanimated, 'useAnimatedStyle');
    try {
      Object.assign(Platform, { OS: platform });
      snapshot = makeSnapshot({ directory: soloDirectory() });
      render(<OxyAuthChooser onComplete={jest.fn()} />);
      const dependencies = animated.mock.calls.map(([, deps]) => deps);
      expect(dependencies.length).toBeGreaterThan(0);
      if (platform === 'web') {
        expect(dependencies).toContainEqual([expect.objectContaining({ value: 0 })]);
      } else {
        expect(dependencies.every((deps) => deps === undefined)).toBe(true);
      }
    } finally {
      Object.assign(Platform, { OS: original });
      animated.mockRestore();
    }
  });

  it('renders NOTHING without a controller (sessionMode: "identity" has no account dialog)', () => {
    mockController = null;
    snapshot = makeSnapshot({ view: 'signin' });

    const { container } = render(<OxyAuthChooser />);

    expect(container.innerHTML).toBe('');
    expect(screen.queryByTestId('continue-with-oxy')).toBeNull();
  });

  it('leads with the hero and collapses the switch list behind the "Switch account" row', () => {
    snapshot = makeSnapshot({
      directory: makeDirectory(
        [
          {
            id: 'p-alice',
            userId: 'a',
            displayName: 'Alice',
            contexts: [{ id: 'ctx-alice', accountId: 'a', displayName: 'Alice' }],
          },
          {
            id: 'p-bob',
            userId: 'b',
            displayName: 'Bob',
            contexts: [{ id: 'ctx-bob', accountId: 'b', displayName: 'Bob' }],
          },
        ],
        'ctx-alice',
      ),
    });

    render(<OxyAuthChooser />);

    // The compact identity card is the disclosure; no greeting or duplicate
    // active-account row. Collapsed actions are not focusable.
    expect(screen.queryByText('Hi, Alice!')).toBeNull();
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Manage your Oxy account' })).toBeTruthy();
    const row = screen.getByRole('button', { name: 'Switch account' });
    expect(row.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(row);

    expect(
      screen.getByRole('button', { name: 'Switch account' }).getAttribute('aria-expanded'),
    ).toBe('true');
    expect(screen.queryByRole('button', { name: 'Alice' })).toBeNull();
    expect(screen.getByText('Bob')).toBeTruthy();
    expect(screen.getByText('Add another account')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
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

  it.each([
    ['Manage your Oxy account', 'ManageAccount'],
    ['Help & feedback', 'HelpSupport'],
    ['Oxy settings', 'Preferences'],
    ['Your data in Oxy', { screen: 'ManageAccount', props: { section: 'data' } }],
    ['Privacy Policy', { screen: 'LegalDocuments', props: { initialStep: 1 } }],
    ['Terms of Service', { screen: 'LegalDocuments', props: { initialStep: 2 } }],
  ])('keeps the menu mounted when opening %s inside its history', (label, route) => {
    snapshot = makeSnapshot({ directory: soloDirectory() });
    const onComplete = jest.fn();
    render(<OxyAuthChooser onComplete={onComplete} />);
    fireEvent.click(screen.getByRole('button', { name: label as string }));
    expect(showBottomSheet).toHaveBeenCalledWith(route);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it.each([
    ['basic', 85, 'Get an Oxy One plan', false],
    ['pro', 85.1, 'Oxy One Pro', true],
    ['business', 20, 'Oxy One Business', false],
  ] as const)(
    'shows the %s plan independently of storage actions at %s%%',
    async (plan, used, label, showActions) => {
      const zero = { bytes: 0, count: 0 };
      mockStorageUsage = {
        plan,
        totalUsedBytes: used,
        totalLimitBytes: 100,
        categories: {
          documents: { bytes: used, count: 1 },
          photosVideos: zero,
          recordings: zero,
          mail: zero,
          family: zero,
          other: zero,
        },
        updatedAt: '2026-10-17',
      };
      snapshot = makeSnapshot({ directory: soloDirectory() });
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      render(<OxyAuthChooser />);
      const planButton = screen.getByRole('button', { name: label });
      expect(Boolean(screen.queryByRole('button', { name: 'Get storage' }))).toBe(showActions);
      expect(Boolean(screen.queryByRole('button', { name: 'Clean up space' }))).toBe(showActions);
      fireEvent.click(planButton);
      expect(showBottomSheet).toHaveBeenCalledWith('OxyOne');
      expect(openURL).not.toHaveBeenCalled();
      openURL.mockRestore();
    },
  );

  it('keeps manage on the SDK screen while add-account goes to the consumer hook', () => {
    const onAddAccount = jest.fn();
    registerAccountDialogConsumerHooks({ onAddAccount });

    snapshot = makeSnapshot({
      directory: makeDirectory(
        [
          {
            id: 'p-alice',
            userId: 'a',
            displayName: 'Alice',
            contexts: [{ id: 'ctx-alice', accountId: 'a', displayName: 'Alice' }],
          },
          {
            id: 'p-bob',
            userId: 'b',
            displayName: 'Bob',
            contexts: [{ id: 'ctx-bob', accountId: 'b', displayName: 'Bob' }],
          },
        ],
        'ctx-alice',
      ),
    });

    render(<OxyAuthChooser />);

    fireEvent.click(screen.getByRole('button', { name: 'Manage your Oxy account' }));
    expect(showBottomSheet).toHaveBeenCalledWith('ManageAccount');

    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    fireEvent.click(screen.getByText('Add another account'));
    expect(onAddAccount).toHaveBeenCalledTimes(1);
    expect(controller.add).not.toHaveBeenCalled();
  });

  it('renders app-owned menu items from registered consumer hooks', () => {
    const onCustom = jest.fn();
    registerAccountDialogConsumerHooks({
      menuItems: [{ key: 'inbox-settings', label: 'Inbox settings', onPress: onCustom }],
    });

    snapshot = makeSnapshot({
      directory: soloDirectory(),
    });

    render(<OxyAuthChooser />);

    fireEvent.click(screen.getByText('Inbox settings'));
    expect(onCustom).toHaveBeenCalledTimes(1);
  });

  it('renders app sections and closes before navigating, while keepOpen actions stay in place', () => {
    const order: string[] = [];
    const onDisabled = jest.fn();
    registerAccountDialogConsumerHooks({
      menuSections: [
        {
          key: 'app',
          title: 'This app',
          items: [
            {
              key: 'navigate',
              label: 'App settings',
              description: 'Preferences',
              badge: 'New',
              onPress: () => order.push('navigate'),
            },
            {
              key: 'local',
              label: 'Refresh status',
              keepOpen: true,
              onPress: () => order.push('refresh'),
            },
            { key: 'disabled', label: 'Not available', disabled: true, onPress: onDisabled },
          ],
        },
      ],
    });
    snapshot = makeSnapshot({ directory: soloDirectory() });
    render(<OxyAuthChooser onComplete={() => order.push('close')} />);
    expect(screen.getByText('This app')).toBeTruthy();
    fireEvent.click(screen.getByText('App settings'));
    expect(order).toEqual(['close', 'navigate']);
    fireEvent.click(screen.getByText('Refresh status'));
    expect(order).toEqual(['close', 'navigate', 'refresh']);
    fireEvent.click(screen.getByText('Not available'));
    expect(onDisabled).not.toHaveBeenCalled();
  });

  it('keeps collapsed account actions out of the accessibility tree', () => {
    snapshot = makeSnapshot({ directory: soloDirectory() });
    render(<OxyAuthChooser />);
    expect(screen.queryByRole('button', { name: 'Add another account' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    expect(screen.getByRole('button', { name: 'Add another account' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    expect(screen.queryByRole('button', { name: 'Add another account' })).toBeNull();
  });

  it('toasts a failed activation instead of rendering an inline banner', async () => {
    snapshot = makeSnapshot({
      directory: makeDirectory(
        [
          {
            id: 'p-alice',
            userId: 'a',
            displayName: 'Alice',
            contexts: [{ id: 'ctx-alice', accountId: 'a', displayName: 'Alice' }],
          },
          {
            id: 'p-bob',
            userId: 'b',
            displayName: 'Bob',
            contexts: [{ id: 'ctx-bob', accountId: 'b', displayName: 'Bob' }],
          },
        ],
        'ctx-alice',
      ),
    });
    // `activateContext` never throws — it resolves `false` for a failed switch
    // (and records the reason on the snapshot, which the chooser never paints).
    controller.activateContext.mockImplementationOnce(async () => {
      snapshot = makeSnapshot({ ...snapshot, error: 'Context not on this device' });
      return false;
    });

    render(<OxyAuthChooser />);
    // Expand the switcher first — the account rows are collapsed by default.
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bob' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'There was a problem switching accounts. Please try again.',
      ),
    );
    // The failure is a toast — never inline text (neither the friendly copy nor
    // the raw controller error string is painted in the dialog body), and the
    // success side effects never run.
    expect(
      screen.queryByText('There was a problem switching accounts. Please try again.'),
    ).toBeNull();
    expect(screen.queryByText('Context not on this device')).toBeNull();
  });

  it('does not render an inline error banner in the accounts or sign-in views (errors go to toasts)', () => {
    isWebBrowserMock.mockReturnValue(false); // stay on signin, no auto-start to qr
    snapshot = makeSnapshot({ view: 'signin', error: 'Something went wrong.' });

    render(<OxyAuthChooser />);

    // A `snapshot.error` no longer paints an inline banner anywhere — the
    // account-switch failure it represents is surfaced as a toast at the call site.
    expect(screen.queryByText('Something went wrong.')).toBeNull();
  });

  describe('grouped by person (ADR 0002)', () => {
    /**
     * `The Oxy Collective` reachable through Nate (who owns it) AND through
     * Alice (a member), plus Nate's own account. This is the device the flat
     * list could not describe: one organization, two routes, two humans.
     */
    const sharedDeviceDirectory = (activeContextId: string | null = 'ctx-nate') =>
      makeDirectory(
        [
          {
            id: 'p-nate',
            userId: 'nate',
            displayName: 'Nate',
            contexts: [
              { id: 'ctx-nate', accountId: 'nate', displayName: 'Nate' },
              { id: 'ctx-nate-org', accountId: 'org', displayName: 'The Oxy Collective' },
            ],
          },
          {
            id: 'p-alice',
            userId: 'alice',
            displayName: 'Alice',
            contexts: [
              { id: 'ctx-alice', accountId: 'alice', displayName: 'Alice' },
              { id: 'ctx-alice-org', accountId: 'org', displayName: 'The Oxy Collective' },
            ],
          },
        ],
        activeContextId,
      );

    const openSwitcher = () => {
      render(<OxyAuthChooser />);
      fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    };

    it('renders the shared organization TWICE, under each person who reaches it', () => {
      snapshot = makeSnapshot({ directory: sharedDeviceDirectory() });

      openSwitcher();

      // Two rows for one account. A list keyed by account id has exactly one
      // slot for `org` and would silently drop whichever route it enumerated
      // second — along with the fact that they are different sessions with
      // different audit actors.
      expect(screen.getAllByRole('button', { name: 'The Oxy Collective' })).toHaveLength(2);
      // And each is named by the person who can operate it.
      expect(screen.getAllByText('Nate').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Alice').length).toBeGreaterThan(0);
    });

    it('activates the route the pressed row belongs to, not the other person’s', async () => {
      snapshot = makeSnapshot({ directory: sharedDeviceDirectory() });

      openSwitcher();
      // The SECOND `org` row is Alice's — the directory enumerates Nate first.
      fireEvent.click(screen.getAllByRole('button', { name: 'The Oxy Collective' })[1]);

      await waitFor(() => expect(controller.activateContext).toHaveBeenCalledWith('ctx-alice-org'));
      expect(controller.activateContext).not.toHaveBeenCalledWith('ctx-nate-org');
    });

    it('does NOT name the operator when every person holds one account', () => {
      // Two people, one personal account each: every row already IS a person, so
      // a header would print each name twice and say nothing.
      snapshot = makeSnapshot({
        directory: makeDirectory(
          [
            {
              id: 'p-alice',
              userId: 'a',
              displayName: 'Alice',
              contexts: [{ id: 'ctx-a', accountId: 'a', displayName: 'Alice' }],
            },
            {
              id: 'p-bob',
              userId: 'b',
              displayName: 'Bob',
              contexts: [{ id: 'ctx-b', accountId: 'b', displayName: 'Bob' }],
            },
          ],
          'ctx-a',
        ),
      });

      openSwitcher();

      // The active account appears once, in the compact summary.
      expect(screen.getAllByText('Alice')).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Sign Alice out of this device' })).toBeNull();
    });

    it('names the operator — and offers per-person sign-out — once somebody holds two', () => {
      snapshot = makeSnapshot({ directory: sharedDeviceDirectory() });

      openSwitcher();

      // Every group gets a header, including single-context ones: an
      // inconsistent list is harder to read than a slightly redundant one.
      expect(screen.getByRole('button', { name: 'Sign Nate out of this device' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Sign Alice out of this device' })).toBeTruthy();
    });

    it('offers a row the server marked unavailable, disabled rather than hidden', async () => {
      snapshot = makeSnapshot({
        directory: makeDirectory(
          [
            {
              id: 'p-nate',
              userId: 'nate',
              displayName: 'Nate',
              contexts: [
                { id: 'ctx-nate', accountId: 'nate', displayName: 'Nate' },
                // A revoked membership. The server returns it rather than
                // omitting it, so the UI can explain the row instead of having
                // it silently vanish.
                {
                  id: 'ctx-nate-org',
                  accountId: 'org',
                  displayName: 'The Oxy Collective',
                  available: false,
                },
              ],
            },
          ],
          'ctx-nate',
        ),
      });

      openSwitcher();

      const row = screen.getByRole('button', { name: 'The Oxy Collective' }) as HTMLButtonElement;
      expect(row.disabled).toBe(true);
      expect(screen.getByText('Unavailable right now')).toBeTruthy();
      fireEvent.click(row);
      await Promise.resolve();
      // `available` alone decides this. `onDevice` is true here — the delegated
      // session is perfectly alive — and offering the row on that ground would
      // be offering a button the server answers 403 to and then heals away.
      expect(controller.activateContext).not.toHaveBeenCalled();
    });
  });

  describe('the two removals are not the same removal', () => {
    const nateAndAlice = (activeContextId: string | null = 'ctx-nate') =>
      makeDirectory(
        [
          {
            id: 'p-nate',
            userId: 'nate',
            displayName: 'Nate',
            contexts: [
              { id: 'ctx-nate', accountId: 'nate', displayName: 'Nate' },
              { id: 'ctx-nate-org', accountId: 'org', displayName: 'The Oxy Collective' },
            ],
          },
          {
            id: 'p-alice',
            userId: 'alice',
            displayName: 'Alice',
            contexts: [
              { id: 'ctx-alice', accountId: 'alice', displayName: 'Alice' },
              { id: 'ctx-alice-org', accountId: 'org', displayName: 'The Oxy Collective' },
            ],
          },
        ],
        activeContextId,
      );

    const openSwitcher = () => {
      render(<OxyAuthChooser />);
      fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    };

    it('removes ONE pair through signOutContext, naming the person in the confirmation', async () => {
      snapshot = makeSnapshot({ directory: nateAndAlice() });

      openSwitcher();
      fireEvent.click(screen.getByRole('button', { name: 'Remove The Oxy Collective from Alice' }));

      await waitFor(() => expect(controller.signOutContext).toHaveBeenCalledWith('ctx-alice-org'));
      // Never the principal endpoint, and never Nate's route to the same
      // organization — that is a different session with a different actor.
      expect(controller.signOutPrincipal).not.toHaveBeenCalled();
      expect(controller.signOutContext).not.toHaveBeenCalledWith('ctx-nate-org');
      expect(surfaces.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          description: expect.stringContaining('Alice'),
          destructive: true,
        }),
      );
    });

    it('removes ONE PERSON through signOutPrincipal, never by looping their contexts', async () => {
      snapshot = makeSnapshot({ directory: nateAndAlice() });

      openSwitcher();
      fireEvent.click(screen.getByRole('button', { name: 'Sign Alice out of this device' }));

      await waitFor(() => expect(controller.signOutPrincipal).toHaveBeenCalledWith('p-alice'));
      expect(controller.signOutPrincipal).toHaveBeenCalledTimes(1);
      // Pointing this at the context endpoint would drop one pair and leave the
      // person on the device — the exact conflation the two calls exist to stop.
      expect(controller.signOutContext).not.toHaveBeenCalled();
    });

    it('does nothing when the confirmation is declined', async () => {
      surfaces.confirm.mockResolvedValue(false);
      snapshot = makeSnapshot({ directory: nateAndAlice() });

      openSwitcher();
      fireEvent.click(screen.getByRole('button', { name: 'Sign Alice out of this device' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove The Oxy Collective from Alice' }));

      await waitFor(() => expect(surfaces.confirm).toHaveBeenCalledTimes(2));
      expect(controller.signOutPrincipal).not.toHaveBeenCalled();
      expect(controller.signOutContext).not.toHaveBeenCalled();
    });

    it('toasts a refused removal instead of pretending it worked', async () => {
      controller.signOutContext.mockResolvedValue(false);
      snapshot = makeSnapshot({ directory: nateAndAlice() });

      openSwitcher();
      fireEvent.click(screen.getByRole('button', { name: 'Remove The Oxy Collective from Alice' }));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          'There was a problem removing that account. Please try again.',
        ),
      );
      expect(toast.success).not.toHaveBeenCalled();
    });
  });

  it('activates the CONTEXT id, not the account id, when a non-active row is tapped', async () => {
    snapshot = makeSnapshot({
      directory: makeDirectory(
        [
          {
            id: 'p-alice',
            userId: 'a',
            displayName: 'Alice',
            contexts: [{ id: 'ctx-alice', accountId: 'a', displayName: 'Alice' }],
          },
          {
            id: 'p-bob',
            userId: 'b',
            displayName: 'Bob',
            contexts: [{ id: 'ctx-bob', accountId: 'b', displayName: 'Bob' }],
          },
        ],
        'ctx-alice',
      ),
    });

    render(<OxyAuthChooser onComplete={closeAccountDialog} />);
    // Expand the switcher first — the account rows are collapsed by default.
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bob' }));

    // `ctx-bob`, never `b`: the row names a `principal acting as account` pair,
    // and on a shared device an account id cannot say which person's route it is.
    await waitFor(() => expect(controller.activateContext).toHaveBeenCalledWith('ctx-bob'));
    expect(controller.activateContext).not.toHaveBeenCalledWith('b');
    // The dialog closes AFTER `await controller.activateContext(...)` resolves,
    // so it needs its own wait rather than the next line.
    await waitFor(() => expect(closeAccountDialog).toHaveBeenCalled());
    // The next account reads from its own store: no cache is cleared here.
    // A successful switch fires no error toast.
    expect(toast.error).not.toHaveBeenCalled();
  });

  describe('the account operations report what actually happened', () => {
    const twoPeople = () =>
      makeDirectory(
        [
          {
            id: 'p-alice',
            userId: 'a',
            displayName: 'Alice',
            contexts: [{ id: 'ctx-alice', accountId: 'a', displayName: 'Alice' }],
          },
          {
            id: 'p-bob',
            userId: 'b',
            displayName: 'Bob',
            contexts: [{ id: 'ctx-bob', accountId: 'b', displayName: 'Bob' }],
          },
        ],
        'ctx-alice',
      );

    it('treats a switch whose directory re-read failed as the switch it was: dialog closes, no error', async () => {
      snapshot = makeSnapshot({ directory: twoPeople() });
      // The switch went through; only the re-read after it failed — which also
      // lands on `snapshot.error`. That is the directory's problem, not the switch's.
      controller.activateContext.mockImplementationOnce(async () => {
        snapshot = makeSnapshot({ ...snapshot, error: 'directory boom' });
        return true;
      });

      render(<OxyAuthChooser onComplete={closeAccountDialog} />);
      fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
      fireEvent.click(screen.getByRole('button', { name: 'Bob' }));

      await waitFor(() => expect(closeAccountDialog).toHaveBeenCalled());
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('drops a switch press while another device operation is in flight — neither run nor reported', async () => {
      snapshot = makeSnapshot({ directory: twoPeople() });
      controller.isDeviceMutationInFlight.mockReturnValue(true);

      render(<OxyAuthChooser />);
      fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
      fireEvent.click(screen.getByRole('button', { name: 'Bob' }));
      await Promise.resolve();

      expect(controller.activateContext).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('closes after a sign-out only once the sign-out is confirmed', async () => {
      snapshot = makeSnapshot({ directory: soloDirectory() });
      render(<OxyAuthChooser onComplete={closeAccountDialog} />);

      fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

      await waitFor(() => expect(closeAccountDialog).toHaveBeenCalled());
      // Under the controller's gate, so it cannot race a switch or run twice.
      expect(controller.runDeviceMutation).toHaveBeenCalledTimes(1);
      expect(logout).toHaveBeenCalledTimes(1);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('keeps the dialog open and says so when the sign-out did not go through', async () => {
      logout.mockResolvedValue({ status: 'failed', error: new Error('offline') });
      snapshot = makeSnapshot({ directory: soloDirectory() });
      render(<OxyAuthChooser onComplete={closeAccountDialog} />);

      fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          'There was a problem signing you out. Please try again.',
        ),
      );
      // Closing here would read as "signed out" while the device still holds the session.
      expect(closeAccountDialog).not.toHaveBeenCalled();
    });

    it('does nothing for a sign-out press the gate refused', async () => {
      controller.runDeviceMutation.mockResolvedValueOnce({ ran: false } as never);
      snapshot = makeSnapshot({ directory: soloDirectory() });
      render(<OxyAuthChooser onComplete={closeAccountDialog} />);

      fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      await waitFor(() => expect(controller.runDeviceMutation).toHaveBeenCalled());
      await Promise.resolve();

      expect(logout).not.toHaveBeenCalled();
      expect(closeAccountDialog).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('has no identity row: a web account has no identity to open (ADR 0029 D3)', () => {
      snapshot = makeSnapshot({ directory: soloDirectory() });
      render(<OxyAuthChooser />);
      expect(screen.queryByRole('button', { name: 'Your identity' })).toBeNull();
    });

    it('opens Oxy One within the dialog instead of an external payments page', () => {
      snapshot = makeSnapshot({ directory: soloDirectory() });
      render(<OxyAuthChooser />);
      fireEvent.click(screen.getByRole('button', { name: 'Explore Oxy One plans' }));
      expect(showBottomSheet).toHaveBeenCalledWith('OxyOne');
    });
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

    it('pairs the QR with the server-issued short code and only the approval address', () => {
      snapshot = requestSnapshot({
        route: 'qr',
        approvalUrl: 'https://example.invalid/device?user_code=PRIVATE_QUERY#EXTRA',
        userCode: 'BCDF-2345',
      });
      render(<OxyAuthChooser />);

      expect(screen.getByText('BCDF-2345')).toBeTruthy();
      expect(screen.getByText(/open example.invalid\/device on your phone/)).toBeTruthy();
      expect(screen.queryByText(/PRIVATE_QUERY|EXTRA/)).toBeNull();
    });

    it('renders the delivered-to-Commons surface for the await-push route — no QR', () => {
      snapshot = requestSnapshot({
        route: 'await-push',
        progress: 'delivered-to-commons',
        userCode: 'BCDF-2345',
      });
      render(<OxyAuthChooser />);

      expect(screen.queryByTestId('qrcode')).toBeNull();
      expect(screen.queryByText('BCDF-2345')).toBeNull();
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

describe('shared add-account view with a host drawer', () => {
  afterEach(() => registerAccountDialogConsumerHooks(null));

  it('keeps the dialog open and enters the shared view even if closing the drawer unregisters its hooks', () => {
    snapshot = makeSnapshot({ directory: soloDirectory() });
    mockController = controller;
    mockUser = makeUser('a', 'Alice');
    controller.add.mockClear();
    const onComplete = jest.fn();
    const closeDrawer = jest.fn(() => unregister());
    const unregister = registerAccountDialogConsumerHooks({ onBeforeAddAccount: closeDrawer });

    render(<OxyAuthChooser onComplete={onComplete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    fireEvent.click(screen.getByText('Add another account'));

    expect(closeDrawer).toHaveBeenCalledTimes(1);
    expect(controller.add).toHaveBeenCalledTimes(1);
    expect(closeDrawer.mock.invocationCallOrder[0]).toBeLessThan(
      controller.add.mock.invocationCallOrder[0],
    );
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('preserves the existing override and does not run the shared pre-action', () => {
    snapshot = makeSnapshot({ directory: soloDirectory() });
    mockController = controller;
    mockUser = makeUser('a', 'Alice');
    controller.add.mockClear();
    const onAddAccount = jest.fn();
    const onBeforeAddAccount = jest.fn();
    const onComplete = jest.fn();
    registerAccountDialogConsumerHooks({ onAddAccount, onBeforeAddAccount });

    render(<OxyAuthChooser onComplete={onComplete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    fireEvent.click(screen.getByText('Add another account'));

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onAddAccount).toHaveBeenCalledTimes(1);
    expect(onBeforeAddAccount).not.toHaveBeenCalled();
    expect(controller.add).not.toHaveBeenCalled();
  });
});

describe('shared add-account and signup with the real controller', () => {
  afterEach(() => registerAccountDialogConsumerHooks(null));

  it('reaches signup and can return after the drawer hook unregisters', () => {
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
    const closeDrawer = jest.fn(() => unregister());
    const unregister = registerAccountDialogConsumerHooks({ onBeforeAddAccount: closeDrawer });

    render(<OxyAuthChooser onComplete={onComplete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    fireEvent.click(screen.getByText('Add another account'));
    expect(closeDrawer).toHaveBeenCalledTimes(1);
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
