/**
 * `OxySignInPanel` / `OxyAccountPicker` — THE sign-in screen, the one the
 * account dialog renders (`host="dialog"`) and auth.oxy.so renders as a page
 * (`host="page"`): an email or username, then the code or link from the email,
 * the password, and the authenticator — all in place.
 *
 * The headless `AccountDialogController` and `oxyServices` are doubles.
 * Layout (the `md:` split, which of the QR and "Continue with Oxy" shows) is
 * NativeWind and not observable in jsdom, so these tests assert what each
 * platform OFFERS and what each action DOES.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Linking, Platform } from 'react-native';
import type { DeviceDirectory, LoginSessionResult } from '@oxy.so/contracts';
import type { AccountDialogSnapshot, SignInFlowState } from '@oxy.so/core/session';
import { resolveActiveContext } from '@oxy.so/core/session';

const IDLE_SIGN_IN: SignInFlowState = {
  phase: 'idle',
  authorizeCode: null,
  qrPayload: null,
  approvalUrl: null,
  expiresAt: null,
  error: null,
  failure: null,
  route: null,
  routeFailed: false,
  pushSentAt: null,
  openedAt: null,
  progress: 'idle',
  attempt: 0,
  inline: false,
};

const directory = (activeContextId: string | null): DeviceDirectory => ({
  deviceId: 'device-1',
  revision: 1,
  activeContextId,
  updatedAt: 1_720_000_000_000,
  principals: [
    {
      id: 'p-alice',
      userId: 'alice',
      authuser: 0,
      user: { id: 'alice', username: 'alice', name: { displayName: 'Alice' } },
      contexts: [
        {
          id: 'ctx-alice',
          accountId: 'alice',
          kind: 'personal',
          relationship: 'self',
          account: { id: 'alice', username: 'alice', name: { displayName: 'Alice' }, color: null },
          onDevice: true,
          available: true,
          active: activeContextId === 'ctx-alice',
          lastUsedAt: null,
        },
      ],
    },
  ],
});

const makeSnapshot = (over: Partial<AccountDialogSnapshot> = {}): AccountDialogSnapshot => {
  const dir = over.directory ?? null;
  return {
    view: 'signin',
    backView: null,
    hasSession: false,
    directory: dir,
    activeContext: resolveActiveContext(dir),
    loading: false,
    error: null,
    activatingContextId: null,
    removingContextId: null,
    removingPrincipalId: null,
    signIn: IDLE_SIGN_IN,
    commonsAvailability: 'unknown',
    ...over,
  };
};

let snapshot = makeSnapshot();
let listeners: Array<() => void> = [];
const emit = (next: AccountDialogSnapshot) => {
  snapshot = next;
  for (const listener of listeners) listener();
};

const controller = {
  subscribe: jest.fn((listener: () => void) => {
    listeners.push(listener);
    return () => {
      listeners = listeners.filter((l) => l !== listener);
    };
  }),
  getSnapshot: () => snapshot,
  chooseContext: jest.fn(async (_contextId: string): Promise<string> => 'signing-in'),
  activateContext: jest.fn(async () => true),
  signOutContext: jest.fn(async () => true),
  signOutPrincipal: jest.fn(async () => true),
  signInWithOxy: jest.fn(async () => undefined),
  showQr: jest.fn(async () => undefined),
  startInlineQr: jest.fn(async () => undefined),
  cancelSignIn: jest.fn(),
};

const SESSION: LoginSessionResult = {
  sessionId: 'sess-1',
  deviceId: 'dev-1',
  expiresAt: '2030-01-01T00:00:00.000Z',
  accessToken: 'access-1',
  deviceSecret: 'secret-1',
  user: { id: 'user-1', username: 'ada' },
};
const REQUEST = { requestId: 'req-1', requestSecret: 'S'.repeat(43), expiresAt: 1_900_000_000_000 };
const CHALLENGE = {
  secondFactorRequired: true as const,
  challengeId: 'C'.repeat(43),
  expiresAt: 1_900_000_000_000,
};
const PENDING = { status: 'pending' as const, expiresAt: 1_900_000_000_000 };
const CHOICE = {
  chooseAccount: true as const,
  accounts: [
    { id: 'user-1', username: 'ada' },
    { id: 'user-2', username: 'ada_work', displayName: 'Ada at work', avatar: 'file-2' },
  ],
  expiresAt: 1_900_000_000_000,
};
const apiError = (code: string, status = 401, details?: Record<string, unknown>) =>
  Object.assign(new Error(code), { code, status, ...(details ? { details } : {}) });

const oxyServices = {
  assets: {
    publicUrl: (id: string) => `https://cdn/${id}`,
  },
  auth: {
    email: {
      start: jest.fn(async (_identifier: string): Promise<Record<string, unknown>> => REQUEST),
      confirm: jest.fn(async (_request: unknown): Promise<unknown> => SESSION),
      collect: jest.fn(async (_request: unknown): Promise<unknown> => PENDING),
      choose: jest.fn(async (_request: unknown): Promise<unknown> => SESSION),
    },
    password: {
      signIn: jest.fn(async (_request: unknown): Promise<unknown> => SESSION),
    },
    completeSecondFactor: jest.fn(async (_request: unknown): Promise<unknown> => SESSION),
  },
};
const handleWebSession = jest.fn(async (_session: unknown) => undefined);
const openAccountDialog = jest.fn();
jest.mock('../../../src/ui/context/oxyRuntimeContext', () => ({
  __esModule: true,
  useOxy: () => ({
    accountDialogController: controller,
    openAccountDialog,
    oxyServices,
    handleWebSession,
  }),
  useOptionalOxy: () => null,
}));

jest.mock('../../../src/ui/hooks/useI18n', () => {
  const { translate } = jest.requireActual('@oxy.so/core');
  return {
    __esModule: true,
    useI18n: () => ({
      t: (key: string, vars?: Record<string, string | number>) => translate('en-US', key, vars),
      locale: 'en-US',
    }),
  };
});

jest.mock('../../../src/ui/components/QRCode', () => ({
  __esModule: true,
  QRCode: ({ value, size, renderMark }: { value: string; size: number; renderMark?: unknown }) =>
    require('react').createElement(
      'span',
      {
        'data-testid': 'qrcode',
        'data-size': size,
        'data-branded': Boolean(renderMark),
      },
      value,
    ),
}));

const originalOS = Platform.OS;
const setOS = (os: string): void => {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true, writable: true });
};
afterEach(() => setOS(originalOS));

const isWebBrowserMock = jest.fn(() => true);
jest.mock('../../../src/ui/utils/isWebBrowser', () => ({
  __esModule: true,
  isWebBrowser: () => isWebBrowserMock(),
}));

import {
  EMAIL_RESEND_COOLDOWN_SECONDS,
  EMAIL_SIGNIN_POLL_MS,
  OxySignInPanel,
} from '../../../src/ui/components/signIn/OxySignInPanel';
import { OxySurfaceFrame } from '../../../src/ui/components/OxySurfaceFrame';
import {
  clearSignInFlows,
  closeSignInFlows,
} from '../../../src/ui/components/signIn/signInFlowStore';
import { AccountDialogHostProvider } from '../../../src/ui/components/accountDialogHost';
import {
  InlineCommonsQr,
  QR_CAPTION_FONT_SIZE,
  QR_CAPTION_SCRIM,
} from '../../../src/ui/components/signIn/InlineCommonsQr';

const onSignedIn = jest.fn();
const onCreateAccount = jest.fn();
const renderPanel = (props: Partial<React.ComponentProps<typeof OxySignInPanel>> = {}) =>
  render(<OxySignInPanel onSignedIn={onSignedIn} onCreateAccount={onCreateAccount} {...props} />);

const type = (testID: string, value: string) =>
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const alertText = () => screen.getByRole('alert').textContent;

/** Identifier → "Check your email". */
const reachCheckEmail = async (identifier = 'ada@example.com') => {
  type('signin-identifier', identifier);
  press('signin-identifier-continue');
  await screen.findByTestId('signin-code');
};

beforeEach(() => {
  jest.clearAllMocks();
  clearSignInFlows(controller);
  listeners = [];
  snapshot = makeSnapshot();
  isWebBrowserMock.mockReturnValue(true);
  oxyServices.auth.email.start.mockImplementation(async () => REQUEST);
  oxyServices.auth.email.confirm.mockImplementation(async () => SESSION);
  oxyServices.auth.email.collect.mockImplementation(async () => PENDING);
  oxyServices.auth.email.choose.mockImplementation(async () => SESSION);
  oxyServices.auth.password.signIn.mockImplementation(async () => SESSION);
  oxyServices.auth.completeSecondFactor.mockImplementation(async () => SESSION);
  handleWebSession.mockImplementation(async () => undefined);
  controller.chooseContext.mockImplementation(async () => 'signing-in');
});

describe('the entry — an email or username, and the Commons way in', () => {
  it('on the web: the QR, "Continue with Oxy" below `md`, the email field and its Continue', () => {
    renderPanel();

    expect(screen.getByText('Sign in')).toBeTruthy();
    expect(screen.getByTestId('inline-commons-qr')).toBeTruthy();
    expect(screen.getByTestId('continue-with-oxy')).toBeTruthy();
    expect(screen.getByText('or continue with')).toBeTruthy();
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
    expect(screen.getByTestId('signin-identifier-continue')).toBeTruthy();
    expect(screen.getByTestId('create-account-link')).toBeTruthy();
    expect(screen.getByText('One Oxy account works across Oxy apps')).toBeTruthy();
    expect(screen.queryByText('Use your Oxy account')).toBeNull();
    expect(screen.getByText('Or')).toBeTruthy();
    expect(screen.queryByText("Don't have an account?")).toBeNull();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Create account' })).toBeNull();
    expect(screen.getByText('Terms of Service')).toBeTruthy();
    // No window, no recovery page.
    expect(screen.queryByTestId('recover-link')).toBeNull();
  });

  it('is the same in an app\'s dialog: sign-in happens here, "Continue with Oxy" runs here', () => {
    renderPanel({ host: 'dialog' });
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
    fireEvent.click(screen.getByTestId('continue-with-oxy'));
    expect(controller.signInWithOxy).toHaveBeenCalledTimes(1);
    expect(openAccountDialog).not.toHaveBeenCalled();
  });

  it('on a phone: "Continue with Oxy", then the email field — no QR', () => {
    isWebBrowserMock.mockReturnValue(false);
    setOS('ios');
    renderPanel({ host: 'dialog' });

    expect(screen.queryByTestId('inline-commons-qr')).toBeNull();
    expect(screen.getByTestId('continue-with-oxy')).toBeTruthy();
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
    fireEvent.click(screen.getByTestId('continue-with-oxy'));
    expect(controller.signInWithOxy).toHaveBeenCalledTimes(1);
  });

  it('on a phone without Commons: "Get Commons", and still the email field', async () => {
    isWebBrowserMock.mockReturnValue(false);
    setOS('android');
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    snapshot = makeSnapshot({ commonsAvailability: 'unavailable' });
    renderPanel({ host: 'dialog' });

    expect(screen.queryByTestId('continue-with-oxy')).toBeNull();
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
    fireEvent.click(screen.getByTestId('get-commons-button'));
    await waitFor(() => expect(openURL).toHaveBeenCalledTimes(1));
    openURL.mockRestore();
  });

  it('on a computer (OxyOS, macOS): the QR a phone scans, as on the web', () => {
    isWebBrowserMock.mockReturnValue(false);
    setOS('oxyos');
    renderPanel({ host: 'dialog' });

    expect(screen.getByTestId('inline-commons-qr')).toBeTruthy();
    expect(screen.queryByTestId('get-commons-button')).toBeNull();
  });

  it("asks a platform's own card (OxySurfaceFrame) for the split card's width, as it asks the dialog", () => {
    isWebBrowserMock.mockReturnValue(false);
    setOS('oxyos');
    const onMaxWidthChange = jest.fn();
    const { unmount } = render(
      <OxySurfaceFrame onMaxWidthChange={onMaxWidthChange}>
        <OxySignInPanel host="dialog" onSignedIn={onSignedIn} onCreateAccount={onCreateAccount} />
      </OxySurfaceFrame>,
    );
    expect(onMaxWidthChange).toHaveBeenLastCalledWith(880);
    unmount();
    expect(onMaxWidthChange).toHaveBeenLastCalledWith(null);
  });

  it('on a phone asks the card for no width of its own: there is no split', () => {
    isWebBrowserMock.mockReturnValue(false);
    setOS('ios');
    const onMaxWidthChange = jest.fn();
    render(
      <OxySurfaceFrame onMaxWidthChange={onMaxWidthChange}>
        <OxySignInPanel host="dialog" onSignedIn={onSignedIn} onCreateAccount={onCreateAccount} />
      </OxySurfaceFrame>,
    );
    expect(onMaxWidthChange).not.toHaveBeenCalledWith(880);
  });

  it('asks for an email or username instead of sending nothing', () => {
    renderPanel();
    press('signin-identifier-continue');
    expect(oxyServices.auth.email.start).not.toHaveBeenCalled();
    expect(alertText()).toBe('Enter your email or username.');
  });

  it('pre-fills a login hint and skips the account picker', () => {
    snapshot = makeSnapshot({ directory: directory('ctx-alice') });
    renderPanel({ loginHint: 'alice' });

    expect((screen.getByTestId('signin-identifier') as HTMLInputElement).value).toBe('alice');
    expect(screen.queryByText('Choose an account')).toBeNull();
  });

  it('leads to account creation from "Create account"', () => {
    renderPanel();
    press('create-account-link');
    expect(onCreateAccount).toHaveBeenCalledTimes(1);
  });

  it('names the host app in the explanation when the dialog knows it', () => {
    renderPanel({ appName: 'Mention' });
    expect(screen.queryByText('to continue to Mention')).toBeNull();
    expect(
      screen.getByText('One Oxy account works across Mention and other Oxy apps'),
    ).toBeTruthy();
  });

  it('reads the host app from the provider when the screen was not given one', () => {
    render(
      <AccountDialogHostProvider appName="Mention">
        <OxySignInPanel onSignedIn={onSignedIn} onCreateAccount={onCreateAccount} />
      </AccountDialogHostProvider>,
    );
    expect(
      screen.getByText('One Oxy account works across Mention and other Oxy apps'),
    ).toBeTruthy();
  });
});

describe('"Check your email" — the code or the link', () => {
  it('sends the email and says where it went, without saying whether the account exists', async () => {
    renderPanel();
    await reachCheckEmail(' ada ');

    expect(oxyServices.auth.email.start).toHaveBeenCalledWith('ada');
    expect(screen.getByText('Check your email')).toBeTruthy();
    expect(
      screen.getByText('If an account matches ada, we sent it a code and a sign-in link.'),
    ).toBeTruthy();
    // The QR belongs to the entry only; the photo carousel stays.
    expect(screen.queryByTestId('inline-commons-qr')).toBeNull();
    expect(screen.getByTestId('auth-media-carousel')).toBeTruthy();
  });

  it('signs in once the 6-digit code is typed — no press needed', async () => {
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '123456');

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.email.confirm).toHaveBeenCalledWith({
      requestId: REQUEST.requestId,
      requestSecret: REQUEST.requestSecret,
      code: '123456',
    });
    expect(handleWebSession).toHaveBeenCalledWith(SESSION, { method: 'emailCode' });
  });

  it('is six digit boxes until "Does your code have letters?", then ten characters in two groups, and back', async () => {
    renderPanel();
    await reachCheckEmail();
    const field = () => screen.getByTestId('signin-code');
    expect(field().getAttribute('data-length')).toBe('6');
    expect(field().getAttribute('data-type')).toBe('numeric');

    // Letters never reach the 6-digit field.
    type('signin-code', '23456-');
    expect(oxyServices.auth.email.confirm).not.toHaveBeenCalled();
    expect((field() as HTMLInputElement).value).toBe('23456');

    press('signin-code-letters');
    expect(field().getAttribute('data-length')).toBe('10');
    expect(field().getAttribute('data-type')).toBe('alphanumeric');
    expect(field().getAttribute('data-group-every')).toBe('5');
    // Switching starts the field empty.
    expect((field() as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('signin-code-letters').textContent).toBe(
      'Is your code only numbers?',
    );

    press('signin-code-letters');
    expect(field().getAttribute('data-length')).toBe('6');
    expect(screen.getByTestId('signin-code-letters').textContent).toBe(
      'Does your code have letters?',
    );
  });

  it('takes the 10-character long code as printed, with its dash, any case', async () => {
    renderPanel();
    await reachCheckEmail();
    press('signin-code-letters');
    type('signin-code', '23456-abcde');

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.email.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ code: '23456ABCDE' }),
    );
  });

  it('takes a pasted long code without its dash', async () => {
    renderPanel();
    await reachCheckEmail();
    press('signin-code-letters');
    type('signin-code', 'k7m2pq9xrt');

    await waitFor(() =>
      expect(oxyServices.auth.email.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'K7M2PQ9XRT' }),
      ),
    );
  });

  it('says a complete long code outside its alphabet is wrong, without sending it', async () => {
    renderPanel();
    await reachCheckEmail();
    press('signin-code-letters');
    // `0`, `O`, `1`, `I`, `L` and `U` are never in a long code.
    type('signin-code', 'OOOOO-11111');

    expect(alertText()).toBe("That code isn't right, or it has expired.");
    expect(oxyServices.auth.email.confirm).not.toHaveBeenCalled();
  });

  it('says a wrong code is wrong, clears it, and stays', async () => {
    oxyServices.auth.email.confirm.mockRejectedValueOnce(apiError('EMAIL_CODE_INVALID'));
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '000000');

    await waitFor(() => expect(alertText()).toBe("That code isn't right, or it has expired."));
    expect((screen.getByTestId('signin-code') as HTMLInputElement).value).toBe('');
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(handleWebSession).not.toHaveBeenCalled();
  });

  it("signs in when the email's link is opened in this browser (the collect poll)", async () => {
    jest.useFakeTimers();
    try {
      renderPanel({ host: 'dialog' });
      await reachCheckEmail();

      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS);
      });
      expect(oxyServices.auth.email.collect).toHaveBeenCalledWith({
        requestId: REQUEST.requestId,
        requestSecret: REQUEST.requestSecret,
      });
      expect(onSignedIn).not.toHaveBeenCalled();

      oxyServices.auth.email.collect.mockResolvedValueOnce(SESSION);
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS);
      });
      expect(handleWebSession).toHaveBeenCalledWith(SESSION, { method: 'emailCode' });
      expect(onSignedIn).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('commits a session the link handed over even when the dialog re-renders meanwhile', async () => {
    jest.useFakeTimers();
    try {
      let handOver: (value: unknown) => void = () => undefined;
      const view = renderPanel({ host: 'dialog' });
      await reachCheckEmail();
      oxyServices.auth.email.collect.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            handOver = resolve;
          }),
      );
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS);
      });
      // The parent re-renders with a new callback while the collect is in flight.
      const nextOnSignedIn = jest.fn();
      view.rerender(
        <OxySignInPanel
          host="dialog"
          onSignedIn={nextOnSignedIn}
          onCreateAccount={onCreateAccount}
        />,
      );
      await act(async () => {
        handOver(SESSION);
      });

      expect(handleWebSession).toHaveBeenCalledWith(SESSION, { method: 'emailCode' });
      expect(nextOnSignedIn).toHaveBeenCalledTimes(1);
      expect(oxyServices.auth.email.collect).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops asking once the step goes away', async () => {
    jest.useFakeTimers();
    try {
      const view = renderPanel();
      await reachCheckEmail();
      view.unmount();
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS * 3);
      });
      expect(oxyServices.auth.email.collect).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('holds "Send a new email" for its cooldown, then sends a new one', async () => {
    jest.useFakeTimers();
    try {
      renderPanel();
      await reachCheckEmail();

      const resend = screen.getByTestId('signin-resend') as HTMLButtonElement;
      expect(resend.disabled).toBe(true);
      expect(
        screen.getByText(`Send a new email in ${EMAIL_RESEND_COOLDOWN_SECONDS}s`),
      ).toBeTruthy();

      for (let i = 0; i < EMAIL_RESEND_COOLDOWN_SECONDS; i += 1) {
        await act(async () => {
          jest.advanceTimersByTime(1000);
        });
      }
      expect((screen.getByTestId('signin-resend') as HTMLButtonElement).disabled).toBe(false);
      oxyServices.auth.email.start.mockResolvedValueOnce({ ...REQUEST, requestId: 'req-2' });
      press('signin-resend');
      await waitFor(() =>
        expect(screen.getByTestId('signin-notice').textContent).toBe('We sent a new email.'),
      );
      expect(oxyServices.auth.email.start).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('counts down after a 429 and holds the code until it may retry', async () => {
    oxyServices.auth.email.confirm.mockRejectedValueOnce(
      apiError('SIGNIN_LOCKED', 429, { retryAfterSeconds: 42 }),
    );
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '111111');

    // A wait, not a wrong code: a warning notice above Continue, and the field
    // carries no error of its own.
    const notice = await screen.findByTestId('signin-rate-limit');
    expect(notice.textContent).toBe('Too many attempts. Try again in 42s.');
    expect(notice.querySelector('[role="note"]')?.getAttribute('data-admonition-type')).toBe(
      'warning',
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      notice.compareDocumentPosition(screen.getByTestId('signin-code-continue')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect((screen.getByTestId('signin-code-continue') as HTMLButtonElement).disabled).toBe(true);
  });

  it('goes back to the entry with "Use a different account"', async () => {
    renderPanel();
    await reachCheckEmail();
    press('signin-different-account');
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
  });

  it('says so when this device asked for too many emails', async () => {
    oxyServices.auth.email.start.mockResolvedValueOnce({ ...REQUEST, retryLater: true });
    renderPanel();
    type('signin-identifier', 'ada');
    press('signin-identifier-continue');

    await waitFor(() =>
      expect(alertText()).toBe('We sent several emails already. Wait a few minutes and try again.'),
    );
    expect(screen.queryByTestId('signin-code')).toBeNull();
  });
});

describe('an email that holds several accounts', () => {
  it('after the code, lists them; the one chosen signs in', async () => {
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHOICE);
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '123456');

    await screen.findByTestId('email-account-choice');
    expect(screen.getByText('Choose an account')).toBeTruthy();
    expect(
      screen.getByText('ada@example.com has several accounts. Choose the one to sign in with.'),
    ).toBeTruthy();
    // A name when the account has one, and the handle under it; else the handle.
    expect(screen.getByText('@ada')).toBeTruthy();
    expect(screen.getByText('Ada at work')).toBeTruthy();
    expect(screen.getByText('@ada_work')).toBeTruthy();
    expect(handleWebSession).not.toHaveBeenCalled();

    press('email-account-user-2');
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.email.choose).toHaveBeenCalledWith({
      requestId: REQUEST.requestId,
      requestSecret: REQUEST.requestSecret,
      userId: 'user-2',
    });
    expect(handleWebSession).toHaveBeenCalledWith(SESSION, { method: 'emailCode' });
  });

  it('after the link too (the collect poll), and the poll stops', async () => {
    jest.useFakeTimers();
    try {
      renderPanel({ host: 'dialog' });
      await reachCheckEmail();
      oxyServices.auth.email.collect.mockResolvedValueOnce(CHOICE);
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS);
      });
      expect(screen.getByTestId('email-account-choice')).toBeTruthy();
      const polls = oxyServices.auth.email.collect.mock.calls.length;
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS * 3);
      });
      expect(oxyServices.auth.email.collect).toHaveBeenCalledTimes(polls);
    } finally {
      jest.useRealTimers();
    }
  });

  it('the chosen account still asks for its authenticator', async () => {
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHOICE);
    oxyServices.auth.email.choose.mockResolvedValueOnce(CHALLENGE);
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '123456');
    await screen.findByTestId('email-account-choice');
    press('email-account-user-1');

    await screen.findByTestId('signin-second-factor');
    expect(handleWebSession).not.toHaveBeenCalled();
  });

  it('says so when the choice expired, and goes back with "Use a different account"', async () => {
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHOICE);
    oxyServices.auth.email.choose.mockRejectedValueOnce(apiError('SIGNIN_REQUEST_INVALID'));
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '123456');
    await screen.findByTestId('email-account-choice');
    press('email-account-user-1');

    await screen.findByTestId('signin-choose-error');
    expect(screen.getByText('This sign-in expired. Send a new email.')).toBeTruthy();
    press('signin-different-account');
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
  });
});

describe('in the dialog, the step outlives a remount of the screen', () => {
  // Bloom's responsive surface renders a bottom sheet below `md` and a centered
  // card from `md`: crossing the breakpoint remounts the screen inside. The
  // person must stay on their step — the e2e found them back at "Sign in" with
  // their emailed code already spent.
  it('takes no spaces in the identifier: neither a username nor an email holds one', async () => {
    renderPanel();
    type('signin-identifier', ' ada lovelace@example.com ');
    expect((screen.getByTestId('signin-identifier') as HTMLInputElement).value).toBe(
      'adalovelace@example.com',
    );
    press('signin-identifier-continue');
    await screen.findByTestId('signin-code');
    expect(oxyServices.auth.email.start).toHaveBeenCalledWith('adalovelace@example.com');
  });

  it('never sends a partly typed authenticator code', async () => {
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHALLENGE);
    renderPanel();
    await reachCheckEmail('ada');
    type('signin-code', '123456');
    await screen.findByTestId('signin-second-factor');

    type('signin-second-factor', '123');
    press('signin-second-factor-continue');
    expect(alertText()).toBe("That code isn't right. Try the current one.");
    expect(oxyServices.auth.completeSecondFactor).not.toHaveBeenCalled();
  });

  it('keeps "Two-step verification" and its challenge across a remount', async () => {
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHALLENGE);
    const first = renderPanel({ host: 'dialog' });
    await reachCheckEmail('ada');
    type('signin-code', '123456');
    await screen.findByTestId('signin-second-factor');
    first.unmount();

    renderPanel({ host: 'dialog' });
    expect(screen.getByText('Two-step verification')).toBeTruthy();
    type('signin-second-factor', '654321');
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.completeSecondFactor).toHaveBeenCalledWith({
      challengeId: CHALLENGE.challengeId,
      code: '654321',
    });
  });

  it('keeps "Check your email", its request (the link poll resumes) and the resend cooldown', async () => {
    jest.useFakeTimers();
    try {
      const first = renderPanel({ host: 'dialog' });
      await reachCheckEmail('ada');
      first.unmount();

      renderPanel({ host: 'dialog' });
      expect(
        screen.getByText('If an account matches ada, we sent it a code and a sign-in link.'),
      ).toBeTruthy();
      expect((screen.getByTestId('signin-resend') as HTMLButtonElement).disabled).toBe(true);
      oxyServices.auth.email.collect.mockResolvedValueOnce(SESSION);
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS);
      });
      expect(oxyServices.auth.email.collect).toHaveBeenCalledWith({
        requestId: REQUEST.requestId,
        requestSecret: REQUEST.requestSecret,
      });
      expect(onSignedIn).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('starts over once the dialog closed, and after a sign-in', async () => {
    const first = renderPanel({ host: 'dialog' });
    await reachCheckEmail('ada');
    first.unmount();
    closeSignInFlows(controller); // what `OxyContext` does when the dialog closes
    const second = renderPanel({ host: 'dialog' });
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
    await reachCheckEmail('ada');
    type('signin-code', '123456');
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    second.unmount();
    closeSignInFlows(controller);
    clearSignInFlows(controller); // and when it is opened again

    renderPanel({ host: 'dialog' });
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
  });

  it('a page of its own does not keep it', async () => {
    const first = renderPanel({ host: 'page' });
    await reachCheckEmail('ada');
    first.unmount();
    renderPanel({ host: 'page' });
    expect(screen.getByTestId('signin-identifier')).toBeTruthy();
  });
});

describe('the password, instead of the email', () => {
  it('signs in with the password for the same identifier', async () => {
    renderPanel();
    await reachCheckEmail('ada');
    press('signin-use-password');
    // A password field the person can show (Bloom's eye), not a bare secure input.
    expect(screen.getByTestId('signin-password').getAttribute('type')).toBe('password');
    expect(screen.getByTestId('signin-password').getAttribute('data-revealable')).toBe('true');
    type('signin-password', 'correct horse battery');
    press('signin-password-continue');

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.password.signIn).toHaveBeenCalledWith({
      identifier: 'ada',
      password: 'correct horse battery',
    });
    // A platform's setup store is told it was the password, and given it once.
    expect(handleWebSession).toHaveBeenCalledWith(SESSION, {
      method: 'password',
      password: 'correct horse battery',
    });
  });

  it('hands the password over after its second factor too, and drops it on a refusal', async () => {
    oxyServices.auth.password.signIn
      .mockRejectedValueOnce(apiError('SIGNIN_INVALID_CREDENTIALS'))
      .mockResolvedValueOnce(CHALLENGE);
    oxyServices.auth.completeSecondFactor.mockResolvedValueOnce(SESSION);
    renderPanel();
    await reachCheckEmail('ada');
    press('signin-use-password');
    type('signin-password', 'a wrong one');
    press('signin-password-continue');
    await waitFor(() => expect(oxyServices.auth.password.signIn).toHaveBeenCalledTimes(1));
    type('signin-password', 'correct horse battery');
    press('signin-password-continue');
    await screen.findByTestId('signin-second-factor');
    type('signin-second-factor', '123456');
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(handleWebSession).toHaveBeenCalledTimes(1);
    expect(handleWebSession).toHaveBeenCalledWith(SESSION, {
      method: 'password',
      password: 'correct horse battery',
    });
  });

  it('answers a wrong password without saying which half was wrong', async () => {
    oxyServices.auth.password.signIn.mockRejectedValueOnce(apiError('SIGNIN_INVALID_CREDENTIALS'));
    renderPanel();
    await reachCheckEmail('ada');
    press('signin-use-password');
    type('signin-password', 'nope');
    press('signin-password-continue');

    await waitFor(() =>
      expect(alertText()).toBe(
        "That username, email or password isn't right. If several accounts use this email, sign in with the username.",
      ),
    );
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('"Forgot it?" sends the email and goes back to the code', async () => {
    renderPanel();
    await reachCheckEmail('ada');
    press('signin-use-password');
    press('signin-password-forgot');

    await screen.findByTestId('signin-code');
    expect(oxyServices.auth.email.start).toHaveBeenCalledTimes(2);
    expect(oxyServices.auth.email.start).toHaveBeenLastCalledWith('ada');
  });
});

describe('the authenticator — the second step', () => {
  it("asks for the app's code after the email code, and signs in with it", async () => {
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHALLENGE);
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '123456');

    await screen.findByTestId('signin-second-factor');
    expect(screen.getByText('Two-step verification')).toBeTruthy();
    expect(handleWebSession).not.toHaveBeenCalled();

    type('signin-second-factor', '654321');
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.completeSecondFactor).toHaveBeenCalledWith({
      challengeId: CHALLENGE.challengeId,
      code: '654321',
    });
    expect(handleWebSession).toHaveBeenCalledWith(SESSION, { method: 'emailCode' });
  });

  it('asks after the password too', async () => {
    oxyServices.auth.password.signIn.mockResolvedValueOnce(CHALLENGE);
    renderPanel();
    await reachCheckEmail('ada');
    press('signin-use-password');
    type('signin-password', 'correct horse battery');
    press('signin-password-continue');

    await screen.findByTestId('signin-second-factor');
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('asks after the link too', async () => {
    jest.useFakeTimers();
    try {
      oxyServices.auth.email.collect.mockResolvedValueOnce(CHALLENGE);
      renderPanel();
      await reachCheckEmail();
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS);
      });
      expect(screen.getByTestId('signin-second-factor')).toBeTruthy();
      expect(handleWebSession).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('takes a backup code instead', async () => {
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHALLENGE);
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '123456');
    await screen.findByTestId('signin-second-factor');

    press('signin-toggle-backup');
    expect(screen.getByText('Enter one of your backup codes. Each one works once.')).toBeTruthy();
    expect(screen.getByTestId('signin-second-factor').getAttribute('data-type')).toBe(
      'alphanumeric',
    );
    expect(screen.getByTestId('signin-second-factor').getAttribute('data-length')).toBe('10');
    // Complete, it submits itself — like the authenticator's 6 digits.
    type('signin-second-factor', 'abcde-fgh23');

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.completeSecondFactor).toHaveBeenCalledTimes(1);
    expect(oxyServices.auth.completeSecondFactor).toHaveBeenCalledWith({
      challengeId: CHALLENGE.challengeId,
      code: 'ABCDEFGH23',
    });
  });

  it('says a wrong authenticator code is wrong', async () => {
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHALLENGE);
    oxyServices.auth.completeSecondFactor.mockRejectedValueOnce(apiError('SECOND_FACTOR_INVALID'));
    renderPanel();
    await reachCheckEmail();
    type('signin-code', '123456');
    await screen.findByTestId('signin-second-factor');
    type('signin-second-factor', '000000');

    await waitFor(() => expect(alertText()).toBe("That code isn't right. Try the current one."));
    expect(onSignedIn).not.toHaveBeenCalled();
  });
});

describe('a sign-in in progress is never replaced, nor asked about once spent', () => {
  /** This sign-in registers its account on the device before its session is installed. */
  const deviceListsTheAccount = () =>
    act(() => emit(makeSnapshot({ directory: directory('ctx-alice'), hasSession: false })));

  it('keeps the chosen account on screen while its session is installed, never the picker', async () => {
    let install: () => void = () => undefined;
    handleWebSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          install = () => resolve(undefined);
        }),
    );
    oxyServices.auth.email.confirm.mockResolvedValueOnce(CHOICE);
    renderPanel({ host: 'dialog' });
    await reachCheckEmail();
    type('signin-code', '123456');
    fireEvent.click(await screen.findByRole('button', { name: /Ada at work/ }));
    await waitFor(() => expect(handleWebSession).toHaveBeenCalledTimes(1));

    deviceListsTheAccount();
    expect(screen.queryByRole('button', { name: 'Continue as @alice' })).toBeNull();
    expect(screen.getByRole('button', { name: /Ada at work/ })).toBeTruthy();

    await act(async () => install());
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(controller.chooseContext).not.toHaveBeenCalled();
    expect(controller.signInWithOxy).not.toHaveBeenCalled();
  });

  it('keeps what is being typed when the device turns out to know an account', async () => {
    renderPanel({ host: 'dialog' });
    type('signin-identifier', 'ada@example.com');

    deviceListsTheAccount();
    expect((screen.getByTestId('signin-identifier') as HTMLInputElement).value).toBe(
      'ada@example.com',
    );
  });

  it('does not ask for the link while a typed code is checked, or after it signed in', async () => {
    jest.useFakeTimers();
    try {
      let answer: (value: unknown) => void = () => undefined;
      oxyServices.auth.email.confirm.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      renderPanel({ host: 'dialog' });
      await reachCheckEmail();
      type('signin-code', '123456');
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS * 2);
      });
      expect(oxyServices.auth.email.collect).not.toHaveBeenCalled();

      await act(async () => answer(SESSION));
      expect(onSignedIn).toHaveBeenCalledTimes(1);
      // The host has not closed the screen yet: the request is spent.
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS * 3);
      });
      expect(oxyServices.auth.email.collect).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('asks again after a wrong code: the link may still be opened', async () => {
    jest.useFakeTimers();
    try {
      oxyServices.auth.email.confirm.mockRejectedValueOnce(apiError('EMAIL_CODE_INVALID'));
      renderPanel({ host: 'dialog' });
      await reachCheckEmail();
      type('signin-code', '000000');
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS);
      });
      expect(oxyServices.auth.email.collect).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  // Mention resets its tree for a new account, surface host included: the
  // sign-in that made the account active remounts the dialog it runs in. The
  // screen used to start over there, as "Add another account", with a QR
  // request of its own (owner QA, 2027-01-02).
  describe('when the account it installs makes the app remount the dialog', () => {
    const qrWouldShow = () => screen.queryByTestId('inline-commons-qr');
    const startedOver = () =>
      screen.queryByText('Add another account') ?? screen.queryByTestId('signin-identifier');
    /** Reach the code, type it, and hold the session's installation. */
    const signInHeld = async (signedIn = false) => {
      let install: () => void = () => undefined;
      let refuse: (reason: Error) => void = () => undefined;
      handleWebSession.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            install = () => resolve(undefined);
            refuse = reject;
          }),
      );
      snapshot = makeSnapshot({ hasSession: signedIn });
      const view = renderPanel({ host: 'dialog' });
      await reachCheckEmail();
      type('signin-code', '123456');
      await waitFor(() => expect(handleWebSession).toHaveBeenCalledTimes(1));
      snapshot = makeSnapshot({ hasSession: true, directory: directory('ctx-alice') });
      return { view, install, refuse };
    };

    it.each([
      ['signing in', false],
      ['adding an account', true],
    ])('%s: keeps its step, busy, until the dialog closes', async (_what, signedIn) => {
      const { view, install } = await signInHeld(signedIn);
      view.unmount();
      renderPanel({ host: 'dialog' });

      expect(screen.getByText('Check your email')).toBeTruthy();
      expect(startedOver()).toBeNull();
      expect(qrWouldShow()).toBeNull();
      expect((screen.getByTestId('signin-different-account') as HTMLButtonElement).disabled).toBe(
        true,
      );

      await act(async () => install());
      expect(onSignedIn).toHaveBeenCalledTimes(1);
      expect(startedOver()).toBeNull();
    });

    it('keeps it while the closed dialog animates away too', async () => {
      const { view, install } = await signInHeld();
      await act(async () => install());
      expect(onSignedIn).toHaveBeenCalledTimes(1);
      act(() => closeSignInFlows(controller));
      view.unmount();
      renderPanel({ host: 'dialog' });

      expect(screen.getByText('Check your email')).toBeTruthy();
      expect(startedOver()).toBeNull();
      expect(qrWouldShow()).toBeNull();
      expect(oxyServices.auth.email.collect).not.toHaveBeenCalled();
    });

    it('says why, and lets the person go on, when the installation fails after it', async () => {
      const { view, refuse } = await signInHeld();
      view.unmount();
      renderPanel({ host: 'dialog' });
      await act(async () => refuse(new Error('storage refused')));

      expect(onSignedIn).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toBeTruthy();
      // The code is spent, so it starts over, with the address still there.
      expect(screen.queryByTestId('signin-code')).toBeNull();
      expect((screen.getByTestId('signin-identifier') as HTMLInputElement).value).toBe(
        'ada@example.com',
      );
    });

    it('does not read as adding an account once the session exists', () => {
      const view = renderPanel({ host: 'dialog' });
      act(() => emit(makeSnapshot({ hasSession: true })));
      expect(screen.queryByText('Add another account')).toBeNull();
      view.unmount();
      renderPanel({ host: 'dialog' });
      expect(screen.queryByText('Add another account')).toBeNull();
      expect(screen.getByText('Sign in')).toBeTruthy();
    });
  });

  it('never asks about a finished sign-in again when the dialog remounts the screen', async () => {
    jest.useFakeTimers();
    try {
      const view = renderPanel({ host: 'dialog' });
      await reachCheckEmail();
      type('signin-code', '123456');
      await act(async () => {
        await Promise.resolve();
      });
      expect(onSignedIn).toHaveBeenCalledTimes(1);
      // A tick of the "Send a new email" countdown.
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      view.unmount();
      renderPanel({ host: 'dialog' });
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS * 3);
      });
      expect(oxyServices.auth.email.collect).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('never asks about an accepted code again when its session could not be installed', async () => {
    jest.useFakeTimers();
    try {
      renderPanel({ host: 'dialog' });
      await reachCheckEmail();
      handleWebSession.mockRejectedValueOnce(
        Object.assign(new Error('The request session changed'), {
          code: 'AUTH_SESSION_CHANGED',
          status: 401,
        }),
      );
      type('signin-code', '123456');
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS * 3);
      });
      expect(handleWebSession).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(screen.queryByTestId('signin-code')).toBeNull();
      expect(oxyServices.auth.email.collect).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("says why a session the email's link handed over could not be installed", async () => {
    jest.useFakeTimers();
    try {
      renderPanel({ host: 'dialog' });
      await reachCheckEmail();
      oxyServices.auth.email.collect.mockResolvedValueOnce(SESSION);
      handleWebSession.mockRejectedValueOnce(new Error('storage refused'));
      await act(async () => {
        jest.advanceTimersByTime(EMAIL_SIGNIN_POLL_MS);
      });
      expect(onSignedIn).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a returning device — the account picker', () => {
  it('in the dialog, signed out: the device account reads "Continue as @handle" and signs in as it', async () => {
    snapshot = makeSnapshot({ directory: directory('ctx-alice'), hasSession: false });
    renderPanel({ host: 'dialog' });

    expect(screen.getByText('Choose an account')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue as @alice' }));

    await waitFor(() => expect(controller.chooseContext).toHaveBeenCalledWith('ctx-alice'));
    // The request runs in the dialog, which the controller closes when it lands.
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('in the dialog, signed in: no picker — the rows are the accounts it would add — and "Add another account"', () => {
    snapshot = makeSnapshot({ view: 'add', directory: directory('ctx-alice'), hasSession: true });
    renderPanel({ host: 'dialog' });

    expect(screen.queryByText('Choose an account')).toBeNull();
    expect(screen.getByText('Add another account')).toBeTruthy();
    expect(screen.getByText('Sign in with another account')).toBeTruthy();
    expect(screen.queryByText('One Oxy account works across Oxy apps')).toBeNull();
  });

  it('in the dialog, signed out, titles the entry "Sign in" even though the device lists an account (#1375)', () => {
    snapshot = makeSnapshot({ directory: directory('ctx-alice'), hasSession: false });
    renderPanel({ host: 'dialog' });

    fireEvent.click(screen.getByTestId('use-another-account'));
    expect(screen.getByText('Sign in')).toBeTruthy();
  });

  it('on a page, the account already active here continues at once', async () => {
    controller.chooseContext.mockResolvedValueOnce('current');
    snapshot = makeSnapshot({ directory: directory('ctx-alice'), hasSession: true });
    renderPanel({ host: 'page', appName: 'Console' });

    expect(screen.getByText('to continue to Console')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
  });

  it('on a page, a switch continues at once: the next account has its own store to read', async () => {
    controller.chooseContext.mockResolvedValueOnce('switched');
    snapshot = makeSnapshot({ directory: directory('ctx-alice'), hasSession: true });
    renderPanel({ host: 'page' });

    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
  });

  it('a pair that cannot be activated falls back to signing in as it explicitly', async () => {
    controller.chooseContext.mockResolvedValueOnce('failed');
    snapshot = makeSnapshot({ directory: directory('ctx-alice'), hasSession: true });
    renderPanel({ host: 'page' });

    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    await waitFor(() =>
      expect((screen.getByTestId('signin-identifier') as HTMLInputElement).value).toBe('alice'),
    );
    expect(onSignedIn).not.toHaveBeenCalled();
  });
});

describe('on a page, a request the controller runs finishes the page’s sign-in', () => {
  it('reports a completion that started after the page mounted', () => {
    snapshot = makeSnapshot({ signIn: { ...IDLE_SIGN_IN, attempt: 3 } });
    renderPanel({ host: 'page' });
    expect(onSignedIn).not.toHaveBeenCalled();

    act(() => emit(makeSnapshot({ signIn: { ...IDLE_SIGN_IN, phase: 'completed', attempt: 4 } })));
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('ignores a completion already on the controller when the page mounted', () => {
    snapshot = makeSnapshot({ signIn: { ...IDLE_SIGN_IN, phase: 'completed', attempt: 3 } });
    renderPanel({ host: 'page' });
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('leaves the dialog’s completions to the controller, which closes it', () => {
    renderPanel({ host: 'dialog' });
    act(() => emit(makeSnapshot({ signIn: { ...IDLE_SIGN_IN, phase: 'completed', attempt: 9 } })));
    expect(onSignedIn).not.toHaveBeenCalled();
  });
});

describe('InlineCommonsQr — the embedded QR', () => {
  /**
   * `onLayout` is the one signal the block is on screen. The RN stub renders a
   * plain `<div>` and forwards no layout, so the handler is reached on the
   * stub `View`'s own fiber, one above that node.
   */
  const layOut = (width: number) =>
    act(() => {
      const node = screen.getByTestId('inline-commons-qr') as unknown as Record<
        string,
        { return?: { memoizedProps?: { onLayout?: (e: unknown) => void } } }
      >;
      const fiberKey = Object.keys(node).find((k) => k.startsWith('__reactFiber'));
      node[fiberKey as string].return?.memoizedProps?.onLayout?.({
        nativeEvent: { layout: { width, height: width, x: 0, y: 0 } },
      });
    });

  it('asks for a code only once it is laid out on screen, never while hidden', () => {
    render(<InlineCommonsQr controller={controller as never} />);
    expect(controller.startInlineQr).not.toHaveBeenCalled();

    layOut(0);
    expect(controller.startInlineQr).not.toHaveBeenCalled();
    layOut(128);
    expect(controller.startInlineQr).toHaveBeenCalledTimes(1);
  });

  it('draws the code it was given', () => {
    snapshot = makeSnapshot({
      signIn: {
        ...IDLE_SIGN_IN,
        phase: 'waiting',
        inline: true,
        qrPayload: 'oxycommons://approve?code=C',
        route: 'qr',
      },
    });
    render(<InlineCommonsQr controller={controller as never} />);
    expect(screen.getByTestId('qrcode').textContent).toBe('oxycommons://approve?code=C');
    expect(screen.getByText('Have Commons on your phone?')).toBeTruthy();
    expect(screen.getByTestId('qrcode').getAttribute('data-size')).toBe('231');
    expect(screen.getByTestId('qrcode').getAttribute('data-branded')).toBe('true');
    expect(screen.queryByTestId('signin-qr-code')).toBeNull();
    expect(screen.getByTestId('signin-qr-caption').textContent).toBe(
      'Scan with Commons to sign in',
    );
    expect(QR_CAPTION_FONT_SIZE).toBeGreaterThanOrEqual(16);
    expect(QR_CAPTION_SCRIM).toBe('rgba(0, 0, 0, 0.6)');
  });

  it('renders the current short code alongside the QR and retires both together', () => {
    const signIn: SignInFlowState = {
      ...IDLE_SIGN_IN,
      phase: 'waiting',
      inline: true,
      qrPayload: 'oxycommons://approve?code=OPAQUE',
      userCode: 'BCDF-2345',
      authorizeCode: 'OTHER-HANDLE',
      route: 'qr',
    };
    snapshot = makeSnapshot({ signIn });
    render(<InlineCommonsQr controller={controller as never} />);
    expect(screen.getByTestId('signin-qr-code').textContent).toBe('BCDF-2345');
    expect(screen.getByText(/enter this code in Commons/)).toBeTruthy();
    expect(screen.queryByTestId('signin-qr-caption')).toBeNull();
    expect(screen.queryByText('OTHER-HANDLE')).toBeNull();

    act(() => emit(makeSnapshot({ signIn: { ...signIn, progress: 'confirming-identity' } })));
    expect(screen.queryByTestId('qrcode')).toBeNull();
    expect(screen.queryByTestId('signin-qr-code')).toBeNull();
    expect(screen.queryByText(/enter this code in Commons/)).toBeNull();
  });

  it('replaces an expired code by itself', () => {
    snapshot = makeSnapshot({
      signIn: { ...IDLE_SIGN_IN, phase: 'error', failure: 'expired', inline: true, attempt: 2 },
    });
    render(<InlineCommonsQr controller={controller as never} />);
    expect(controller.startInlineQr).toHaveBeenCalledTimes(1);
  });

  it('leaves an approved request to finish when its sign-in remounts the block', () => {
    snapshot = makeSnapshot({ signIn: { ...IDLE_SIGN_IN, phase: 'authorized', inline: true } });
    const first = render(<InlineCommonsQr controller={controller as never} />);
    layOut(128);
    first.unmount();
    render(<InlineCommonsQr controller={controller as never} />);
    layOut(128);
    expect(controller.startInlineQr).not.toHaveBeenCalled();
    expect(controller.cancelSignIn).not.toHaveBeenCalled();
  });

  it('withdraws its own live request on the way out, and leaves anyone else’s alone', () => {
    snapshot = makeSnapshot({ signIn: { ...IDLE_SIGN_IN, phase: 'waiting', inline: true } });
    const first = render(<InlineCommonsQr controller={controller as never} />);
    layOut(128);
    first.unmount();
    expect(controller.cancelSignIn).toHaveBeenCalledTimes(1);

    controller.cancelSignIn.mockClear();
    snapshot = makeSnapshot({ signIn: { ...IDLE_SIGN_IN, phase: 'waiting', inline: false } });
    const second = render(<InlineCommonsQr controller={controller as never} />);
    layOut(128);
    second.unmount();
    expect(controller.cancelSignIn).not.toHaveBeenCalled();
  });
});
