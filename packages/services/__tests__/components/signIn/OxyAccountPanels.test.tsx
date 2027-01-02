/**
 * The account screens built on the sign-in shell:
 *
 *  - `OxySignUpPanel` — username → email → code → signed in (every platform);
 *  - `OxyDeleteAccountPanel` — typed username → a code by email (+ the
 *    authenticator's) → deleted and signed out;
 *  - `OxyPasswordPanel` — set or change the password, confirmed by email code
 *    or the current password;
 *  - `OxyAuthenticatorPanel` — set up (QR, first code, backup codes shown
 *    once), new backup codes, turn off.
 *
 * `oxyServices` is a double, so these assert what each step SENDS and when a
 * session is committed.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Linking } from 'react-native';
import { surfaces } from '@oxy.so/bloom/surfaces';
import { toast } from '@oxy.so/bloom/toast';
import type { LoginSessionResult, SignInMethods } from '@oxy.so/contracts';

const SESSION: LoginSessionResult = {
  sessionId: 'sess-1',
  deviceId: 'dev-1',
  expiresAt: '2030-01-01T00:00:00.000Z',
  accessToken: 'access-1',
  deviceSecret: 'secret-1',
  user: { id: 'user-1', username: 'ada' },
};
const TICKET = 'T'.repeat(43);
const BACKUP_CODES = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
const apiError = (code: string, status = 401, details?: unknown, message = code) =>
  Object.assign(new Error(message), { code, status, details });

const oxyServices = {
  auth: {
    checkUsername: jest.fn(async (_username: string) => ({ available: true, message: '' })),
    email: {
      startVerification: jest.fn(async (_request: unknown) => ({
        verificationId: 'v-1',
        expiresAt: 1_900_000_000_000,
      })),
      confirmVerification: jest.fn(async (_id: string, _code: string) => ({
        ticket: TICKET,
        expiresAt: 1_900_000_000_000,
        username: null as string | null,
      })),
    },
    signUp: jest.fn(async (_request: unknown): Promise<LoginSessionResult> => SESSION),
    requestReauthCode: jest.fn(async (_action: string) => ({
      verificationId: 'r-1',
      expiresAt: 1_900_000_000_000,
    })),
    password: {
      set: jest.fn(async (_request: unknown) => ({ success: true as const })),
    },
    totp: {
      enroll: jest.fn(async () => ({
        secret: 'JBSWY3DPEHPK3PXP',
        otpauthUri: 'otpauth://totp/Oxy:ada?secret=JBSWY3DPEHPK3PXP',
      })),
      confirm: jest.fn(async (_code: string, _reauth: unknown) => BACKUP_CODES),
      regenerateBackupCodes: jest.fn(async (_reauth: unknown) => BACKUP_CODES),
      disable: jest.fn(async (_reauth: unknown) => ({ success: true as const })),
    },
  },
};
/** The provider's operation: the server's deletion, then this app's session of the account. */
const deleteAccount = jest.fn(async (_confirmText: string, _proof: unknown, onGone?: () => void) =>
  onGone?.(),
);
const handleWebSession = jest.fn(async (_session: unknown) => undefined);
let user: { id: string; username: string; publicKey?: string } | null = {
  id: 'user-1',
  username: 'ada',
};
let methods: SignInMethods = {
  hasEmail: true,
  hasPassword: false,
  totpEnabled: false,
  backupCodesRemaining: 0,
};
let snapshot = { commonsAvailability: 'unknown' };
const dialogController = {};

jest.mock('../../../src/ui/context/oxyRuntimeContext', () => ({
  __esModule: true,
  useOxy: () => ({
    oxyServices,
    currentLanguage: 'es-ES',
    campaignAttribution: { utmSource: 'newsletter' },
    handleWebSession,
    deleteAccount,
    user,
    accountDialogController: dialogController,
  }),
  useOptionalOxy: () => null,
}));

jest.mock('../../../src/ui/hooks/accountDialogSnapshot', () => ({
  __esModule: true,
  useAccountDialogSnapshot: () => snapshot,
}));

const refreshMethods = jest.fn(async () => undefined);
jest.mock('../../../src/ui/hooks/queries/useAuthMethods', () => ({
  __esModule: true,
  useSignInMethods: () => ({ value: methods, refresh: refreshMethods }),
}));

const copyText = jest.fn(async (_text: string) => undefined);
jest.mock('../../../src/ui/utils/clipboard', () => ({
  __esModule: true,
  copyText: (text: string) => copyText(text),
}));

jest.mock('../../../src/ui/components/QRCode', () => ({
  __esModule: true,
  QRCode: ({ value }: { value: string }) =>
    require('react').createElement('span', { 'data-testid': 'qrcode' }, value),
}));

const isWebBrowserMock = jest.fn(() => true);
jest.mock('../../../src/ui/utils/isWebBrowser', () => ({
  __esModule: true,
  isWebBrowser: () => isWebBrowserMock(),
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

import {
  resetUsernameLookupBudget,
  USERNAME_LOOKUP_BACKGROUND_MAX,
  USERNAME_LOOKUP_LIMIT,
} from '../../../src/ui/utils/usernameLookupBudget';
import { AccountDialogHostProvider } from '../../../src/ui/components/accountDialogHost';
import { OxySignUpPanel } from '../../../src/ui/components/signIn/OxySignUpPanel';
import {
  clearSignInFlows,
  closeSignInFlows,
} from '../../../src/ui/components/signIn/signInFlowStore';
import { OxyDeleteAccountPanel } from '../../../src/ui/components/signIn/OxyDeleteAccountPanel';
import DeleteAccountScreen from '../../../src/ui/screens/DeleteAccountScreen';
import { OxyPasswordPanel } from '../../../src/ui/components/signIn/OxyPasswordPanel';
import { OxyAuthenticatorPanel } from '../../../src/ui/components/signIn/OxyAuthenticatorPanel';

const type = (testID: string, value: string) =>
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const alertText = () => screen.getByRole('alert').textContent;

/** An adult's date of birth, for the flows that are about something else. */
const ADULT_BIRTHDATE = '1990-05-17';

/** The ISO date of someone who turned `years` a month ago, in the device zone. */
const bornYearsAgo = (years: number) => {
  const now = new Date();
  const date = new Date(now.getFullYear() - years, now.getMonth() - 1, 15);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-15`;
};

/** The three lists of the date-of-birth field, and the ISO date they show. */
const BIRTHDATE_LISTS = ['Year', 'Month', 'Day'];
const birthdateList = (name: string) => screen.getByLabelText(name) as HTMLSelectElement;
const chooseBirthdate = (iso: string) => {
  for (const [index, part] of iso.split('-').entries()) {
    fireEvent.change(birthdateList(BIRTHDATE_LISTS[index]), {
      target: { value: `${Number(part)}` },
    });
  }
};
const chosenBirthdate = () =>
  BIRTHDATE_LISTS.map((name) => birthdateList(name).value.padStart(2, '0')).join('-');

/** From the username step to the email step, giving a date of birth on the way. */
const continueToEmail = async (dateOfBirth = ADULT_BIRTHDATE) => {
  press('signup-username-continue');
  await screen.findByTestId('signup-birthdate');
  chooseBirthdate(dateOfBirth);
  press('signup-birthdate-continue');
  await screen.findByTestId('signup-email');
};

beforeEach(() => {
  jest.clearAllMocks();
  resetUsernameLookupBudget();
  user = { id: 'user-1', username: 'ada' };
  methods = { hasEmail: true, hasPassword: false, totpEnabled: false, backupCodesRemaining: 0 };
  snapshot = { commonsAvailability: 'unknown' };
  isWebBrowserMock.mockReturnValue(true);
  (surfaces.confirm as jest.Mock).mockResolvedValue(true);
});

describe('creating an account', () => {
  it('walks username → date of birth → email → code, and signs in with the confirmed email', async () => {
    const onSignedIn = jest.fn();
    render(<OxySignUpPanel onSignedIn={onSignedIn} onSignIn={jest.fn()} />);

    // One bar across the four steps, named by where the person is.
    expect(screen.getByTestId('signup-progress').getAttribute('aria-label')).toBe(
      'Step 1 of 4, Username',
    );
    type('signup-username', 'ada');
    press('signup-username-continue');
    await screen.findByTestId('signup-birthdate');
    expect(screen.getByTestId('signup-progress').getAttribute('aria-label')).toBe(
      'Step 2 of 4, Date of birth',
    );
    // An adult's date brings no note about guardians.
    chooseBirthdate(ADULT_BIRTHDATE);
    expect(screen.queryByTestId('signup-birthdate-guardian-note')).toBeNull();
    press('signup-birthdate-continue');
    await screen.findByTestId('signup-email');
    expect(screen.getByTestId('signup-progress').textContent).toBe('Step 3 of 4');
    expect(oxyServices.auth.checkUsername).toHaveBeenCalledWith('ada');
    expect(
      screen.getByText(
        "You can add a password or an authenticator app later, in your account's security settings.",
      ),
    ).toBeTruthy();

    type('signup-email', ' Ada@Example.com ');
    press('signup-email-continue');
    await screen.findByTestId('email-code');
    expect(oxyServices.auth.email.startVerification).toHaveBeenCalledWith({
      purpose: 'signup',
      email: 'ada@example.com',
    });
    expect(screen.getByText('We sent a 6-digit code to ada@example.com.')).toBeTruthy();

    // Six digits submit by themselves.
    type('email-code', '123456');
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.email.confirmVerification).toHaveBeenCalledWith('v-1', '123456');
    expect(oxyServices.auth.signUp).toHaveBeenCalledWith({
      username: 'ada',
      email: 'ada@example.com',
      emailTicket: TICKET,
      dateOfBirth: ADULT_BIRTHDATE,
      languages: ['es-ES'],
      campaignAttribution: { utmSource: 'newsletter' },
    });
    expect(handleWebSession).toHaveBeenCalledWith(SESSION, { method: 'signup' });
  });

  it('stops at a taken username', async () => {
    oxyServices.auth.checkUsername.mockResolvedValueOnce({ available: false, message: '' });
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);

    type('signup-username', 'ada');
    press('signup-username-continue');
    await waitFor(() => expect(alertText()).toBe('That username is taken.'));
    expect(screen.queryByTestId('signup-email')).toBeNull();
  });

  it('drops spaces from the email as it is typed', async () => {
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    await continueToEmail();
    type('signup-email', 'ada @example.com');
    expect((screen.getByTestId('signup-email') as HTMLInputElement).value).toBe('ada@example.com');
  });

  it('drops what a username cannot hold as it is typed', () => {
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);

    type('signup-username', 'hash saah');
    expect((screen.getByTestId('signup-username') as HTMLInputElement).value).toBe('hashsaah');
    expect(screen.getByText('Lowercase letters, numbers, - and _. No spaces.')).toBeTruthy();
  });

  it.each([
    ['ab', 'Use at least 3 characters.'],
    ['Ada', 'Usernames are lowercase. Use lowercase letters, numbers, - and _.'],
    ['a--b', /^Use only letters, numbers, - and _/],
    ['12345', "A username can't be only numbers. Add a letter."],
  ])('says why %p is refused, without asking the server', async (name, message) => {
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);

    type('signup-username', name);
    press('signup-username-continue');
    await waitFor(() => expect(alertText()).toMatch(message));
    expect(oxyServices.auth.checkUsername).not.toHaveBeenCalled();
    expect(screen.queryByTestId('signup-email')).toBeNull();
  });

  it('says why a reserved name is refused, because the server owns that list', async () => {
    oxyServices.auth.checkUsername.mockRejectedValueOnce(
      Object.assign(new Error('This username is reserved and cannot be registered'), {
        code: 'BAD_REQUEST',
        status: 400,
        details: { field: 'username' },
      }),
    );
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);

    type('signup-username', 'admin');
    press('signup-username-continue');
    await waitFor(() =>
      expect(alertText()).toMatch('That username is reserved. Choose another one.'),
    );
    expect(oxyServices.auth.checkUsername).toHaveBeenCalledWith('admin');
    expect(screen.queryByTestId('signup-email')).toBeNull();
  });

  it('goes back to the username, worded, when the server refuses it', async () => {
    oxyServices.auth.signUp.mockRejectedValueOnce(
      apiError('BAD_REQUEST', 400, { field: 'username' }, 'Username cannot be only numbers'),
    );
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    await continueToEmail();
    type('signup-email', 'ada@example.com');
    press('signup-email-continue');
    await screen.findByTestId('email-code');
    type('email-code', '123456');

    await screen.findByTestId('signup-username');
    expect(alertText()).toBe("A username can't be only numbers. Add a letter.");
  });

  it('goes back to the username when it was taken meanwhile', async () => {
    oxyServices.auth.signUp.mockRejectedValueOnce(apiError('USERNAME_TAKEN', 409));
    const onSignedIn = jest.fn();
    render(<OxySignUpPanel onSignedIn={onSignedIn} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    await continueToEmail();
    type('signup-email', 'ada@example.com');
    press('signup-email-continue');
    await screen.findByTestId('email-code');
    type('email-code', '123456');

    await screen.findByTestId('signup-username');
    expect(alertText()).toBe('That username is taken.');
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('says a wrong code is wrong and stays on it', async () => {
    oxyServices.auth.email.confirmVerification.mockRejectedValueOnce(
      apiError('EMAIL_CODE_INVALID'),
    );
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    await continueToEmail();
    type('signup-email', 'ada@example.com');
    press('signup-email-continue');
    await screen.findByTestId('email-code');
    type('email-code', '000000');

    await waitFor(() => expect(alertText()).toBe("That code isn't right, or it has expired."));
    expect(oxyServices.auth.signUp).not.toHaveBeenCalled();
  });

  it('refuses an address that is not one', async () => {
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    await continueToEmail();
    type('signup-email', 'not-an-email');
    press('signup-email-continue');
    expect(alertText()).toBe('Enter a valid email address.');
    expect(oxyServices.auth.email.startVerification).not.toHaveBeenCalled();
  });

  it('does not go on without a date of birth', async () => {
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    press('signup-username-continue');
    await screen.findByTestId('signup-birthdate');
    press('signup-birthdate-continue');
    expect(alertText()).toBe('Choose your date of birth.');
    expect(screen.queryByTestId('signup-email')).toBeNull();

    // Picking one clears the complaint.
    chooseBirthdate(ADULT_BIRTHDATE);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells someone under 13 that a guardian comes next, and still creates the account', async () => {
    const onSignedIn = jest.fn();
    const dateOfBirth = bornYearsAgo(10);
    render(<OxySignUpPanel onSignedIn={onSignedIn} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    press('signup-username-continue');
    await screen.findByTestId('signup-birthdate');
    chooseBirthdate(dateOfBirth);
    expect(screen.getByTestId('signup-birthdate-guardian-note').textContent).toBe(
      'If you are under 13, your account needs a parent or guardian. You invite them right after creating it.',
    );
    // A teenager's date takes the note away again.
    chooseBirthdate(bornYearsAgo(15));
    expect(screen.queryByTestId('signup-birthdate-guardian-note')).toBeNull();

    chooseBirthdate(dateOfBirth);
    press('signup-birthdate-continue');
    await screen.findByTestId('signup-email');
    type('signup-email', 'ada@example.com');
    press('signup-email-continue');
    await screen.findByTestId('email-code');
    type('email-code', '123456');
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.signUp).toHaveBeenCalledWith(expect.objectContaining({ dateOfBirth }));
  });

  it('goes back from the email to the date of birth, which it kept', async () => {
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    await continueToEmail();
    press('signup-back');
    expect(chosenBirthdate()).toBe(ADULT_BIRTHDATE);
    press('signup-birthdate-back');
    expect((screen.getByTestId('signup-username') as HTMLInputElement).value).toBe('ada');
  });

  it('explains Commons, and previews a host profile template without naming a domain', () => {
    render(
      <OxySignUpPanel
        onSignedIn={jest.fn()}
        onSignIn={jest.fn()}
        handlePreviewTemplate="{base}/@{username}"
      />,
    );
    expect(
      screen.getByText('Or create your identity in Commons, and hold your own key.'),
    ).toBeTruthy();
    expect(screen.getByTestId('signup-commons-instead')).toBeTruthy();
    type('signup-username', 'ada');
    expect(screen.getByTestId('signup-handle-preview').textContent).toBe('{base}/@ada');
    expect(screen.queryByText(/mention\.earth/)).toBeNull();
  });

  it('reads the profile template from the provider when the screen was not given one', () => {
    render(
      <AccountDialogHostProvider handlePreviewTemplate="https://example.org/@{username}">
        <OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />
      </AccountDialogHostProvider>,
    );
    type('signup-username', 'ada');
    expect(screen.getByText('https://example.org/@ada')).toBeTruthy();
  });

  it('says whether the username is free while it is typed', async () => {
    jest.useFakeTimers();
    try {
      oxyServices.auth.checkUsername.mockResolvedValueOnce({ available: true, message: '' });
      render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
      type('signup-username', 'ada');
      expect(screen.queryByText('This username is available.')).toBeNull();
      expect(oxyServices.auth.checkUsername).not.toHaveBeenCalled();
      await act(async () => {
        jest.advanceTimersByTime(350);
      });
      expect(oxyServices.auth.checkUsername).toHaveBeenCalledWith('ada');
      expect(screen.getByText('This username is available.')).toBeTruthy();

      oxyServices.auth.checkUsername.mockResolvedValueOnce({ available: false, message: '' });
      type('signup-username', 'takenname');
      await act(async () => {
        jest.advanceTimersByTime(350);
      });
      expect(screen.getByRole('alert').textContent).toBe('That username is taken.');
      expect(screen.queryByText('This username is available.')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves a lookup for Continue after a minute of typing', async () => {
    // Production allows ten lookups a minute. Each pause on a longer prefix
    // used to spend one, and Continue's check was the one that came back 429.
    const handle = 'lunalark2026';
    const drafts = Array.from({ length: handle.length - 2 }, (_, index) =>
      handle.slice(0, index + 3),
    );
    expect(drafts.length).toBeGreaterThan(USERNAME_LOOKUP_BACKGROUND_MAX);
    let calls = 0;
    oxyServices.auth.checkUsername.mockImplementation(async () => {
      calls += 1;
      if (calls > USERNAME_LOOKUP_LIMIT) {
        throw Object.assign(new Error('Too many lookup requests, please try again later.'), {
          status: 429,
        });
      }
      return { available: true, message: '' };
    });
    jest.useFakeTimers();
    try {
      render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
      for (const draft of drafts) {
        type('signup-username', draft);
        await act(async () => {
          jest.advanceTimersByTime(350);
        });
      }
      expect(oxyServices.auth.checkUsername).toHaveBeenCalledTimes(USERNAME_LOOKUP_BACKGROUND_MAX);
      await act(async () => {
        press('signup-username-continue');
      });
      expect(screen.getByTestId('signup-birthdate')).toBeTruthy();
      expect(oxyServices.auth.checkUsername).toHaveBeenCalledTimes(USERNAME_LOOKUP_LIMIT);
      expect(oxyServices.auth.checkUsername).toHaveBeenLastCalledWith(handle);
      expect(screen.queryByText(/Too many attempts/)).toBeNull();
    } finally {
      oxyServices.auth.checkUsername.mockImplementation(async () => ({
        available: true,
        message: '',
      }));
      jest.useRealTimers();
    }
  });

  it('offers Commons instead: its store page on the web', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    press('signup-commons-instead');
    await waitFor(() => expect(openURL).toHaveBeenCalledTimes(1));
    expect(openURL.mock.calls[0][0]).not.toBe('oxycommons://create-identity');
    openURL.mockRestore();
  });

  it('offers Commons instead: straight into it on native when it is installed', async () => {
    isWebBrowserMock.mockReturnValue(false);
    snapshot = { commonsAvailability: 'available' };
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    press('signup-commons-instead');
    await waitFor(() => expect(openURL).toHaveBeenCalledWith('oxycommons://create-identity'));
    openURL.mockRestore();
  });

  it('goes back to signing in', () => {
    const onSignIn = jest.fn();
    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={onSignIn} />);
    press('back-to-sign-in');
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });
});

describe('creating an account in the dialog', () => {
  it('keeps its step across a remount of the screen, and not on a page', async () => {
    clearSignInFlows(dialogController);
    const first = render(
      <OxySignUpPanel host="dialog" onSignedIn={jest.fn()} onSignIn={jest.fn()} />,
    );
    type('signup-username', 'ada');
    await continueToEmail();
    type('signup-email', 'ada@example.com');
    first.unmount();

    const second = render(
      <OxySignUpPanel host="dialog" onSignedIn={jest.fn()} onSignIn={jest.fn()} />,
    );
    expect((screen.getByTestId('signup-email') as HTMLInputElement).value).toBe('ada@example.com');
    second.unmount();

    render(<OxySignUpPanel onSignedIn={jest.fn()} onSignIn={jest.fn()} />);
    expect(screen.getByTestId('signup-username')).toBeTruthy();
    clearSignInFlows(dialogController);
  });

  it('stays on its last step, busy, when the new account makes the app remount the dialog', async () => {
    clearSignInFlows(dialogController);
    let installed: () => void = () => undefined;
    handleWebSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          installed = () => resolve(undefined);
        }),
    );
    const onSignedIn = jest.fn();
    const panel = () => (
      <OxySignUpPanel host="dialog" onSignedIn={onSignedIn} onSignIn={jest.fn()} />
    );
    const first = render(panel());
    type('signup-username', 'ada');
    await continueToEmail();
    type('signup-email', 'ada@example.com');
    press('signup-email-continue');
    await screen.findByTestId('email-code');
    type('email-code', '123456');
    await waitFor(() => expect(handleWebSession).toHaveBeenCalledTimes(1));
    first.unmount();

    const second = render(panel());
    const resend = () => screen.getByTestId('email-code-resend') as HTMLButtonElement;
    expect(resend().disabled).toBe(true);
    await act(async () => installed());
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    second.unmount();

    // And while the closed dialog animates away.
    closeSignInFlows(dialogController);
    render(panel());
    expect(resend().disabled).toBe(true);
    clearSignInFlows(dialogController);
  });
});

describe('deleting an account without a key', () => {
  it('needs the typed username, then a code by email; then deletes and signs out', async () => {
    const onDeleted = jest.fn();
    render(<OxyDeleteAccountPanel onDeleted={onDeleted} />);

    // Nothing is sent before the username is typed.
    press('reauth-send-code');
    expect(alertText()).toBe('Type "ada" to confirm');
    expect(oxyServices.auth.requestReauthCode).not.toHaveBeenCalled();

    type('delete-account-confirm', 'adaa');
    press('reauth-send-code');
    expect(alertText()).toBe('That isn\'t your username. Type "ada" exactly.');
    expect(oxyServices.auth.requestReauthCode).not.toHaveBeenCalled();

    type('delete-account-confirm', 'ada');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    expect(oxyServices.auth.requestReauthCode).toHaveBeenCalledWith('delete_account');

    type('reauth-code', '123456');
    press('reauth-submit');
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    // The last word before it is gone: a destructive confirm, after the proof.
    expect(surfaces.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Delete Account',
        confirmLabel: 'Delete Forever',
        destructive: true,
      }),
    );
    expect(deleteAccount).toHaveBeenCalledWith(
      'ada',
      { reauth: { emailCode: { verificationId: 'r-1', code: '123456' } } },
      expect.any(Function),
    );
    expect(screen.getByText('Your account is deleted.')).toBeTruthy();
  });

  it('says it is done as soon as it is, without waiting for the sign-out', async () => {
    // Signing out takes the account away: what the panel reads is gone with it.
    let signedOut: () => void = () => undefined;
    deleteAccount.mockImplementationOnce((_confirmText, _proof, onGone) => {
      user = null;
      onGone?.();
      return new Promise<undefined>((resolve) => {
        signedOut = () => resolve(undefined);
      });
    });
    const onDeleted = jest.fn();
    render(<OxyDeleteAccountPanel onDeleted={onDeleted} />);
    type('delete-account-confirm', 'ada');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    type('reauth-code', '123456');
    press('reauth-submit');

    expect(await screen.findByText('Your account is deleted.')).toBeTruthy();
    expect(onDeleted).not.toHaveBeenCalled();
    await act(async () => signedOut());
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('closes its surface once the account is gone, and says so', async () => {
    const onClose = jest.fn();
    render(<DeleteAccountScreen onClose={onClose} goBack={jest.fn()} />);
    type('delete-account-confirm', 'ada');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    type('reauth-code', '123456');
    press('reauth-submit');

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith('Your account is deleted.');
  });

  it('asks for the authenticator code too when the account has one', async () => {
    methods = { ...methods, totpEnabled: true, backupCodesRemaining: 10 };
    render(<OxyDeleteAccountPanel />);
    type('delete-account-confirm', 'ada');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    type('reauth-code', '123456');

    press('reauth-submit');
    expect(alertText()).toBe('Enter the code from your authenticator app too.');
    expect(deleteAccount).not.toHaveBeenCalled();

    type('reauth-totp', '654321');
    press('reauth-submit');
    await waitFor(() =>
      expect(deleteAccount).toHaveBeenCalledWith(
        'ada',
        { reauth: { emailCode: { verificationId: 'r-1', code: '123456' }, totpCode: '654321' } },
        expect.any(Function),
      ),
    );
  });

  it('sends nothing when the final confirm is declined, and stays on the screen', async () => {
    (surfaces.confirm as jest.Mock).mockResolvedValueOnce(false);
    const onDeleted = jest.fn();
    render(<OxyDeleteAccountPanel onDeleted={onDeleted} />);
    type('delete-account-confirm', 'ada');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    type('reauth-code', '123456');
    press('reauth-submit');

    await waitFor(() => expect(surfaces.confirm).toHaveBeenCalledTimes(1));
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(screen.getByTestId('reauth-code')).toBeTruthy();
  });

  it('warns in a notice, not a line of body copy', () => {
    render(<OxyDeleteAccountPanel />);
    const warning = screen.getByTestId('delete-account-warning').querySelector('[role="note"]');
    expect(warning?.getAttribute('data-admonition-type')).toBe('warning');
  });

  it('never offers the password: deleting takes an emailed code', () => {
    methods = { ...methods, hasPassword: true };
    render(<OxyDeleteAccountPanel />);
    expect(screen.queryByTestId('reauth-password')).toBeNull();
    expect(screen.queryByTestId('reauth-switch-method')).toBeNull();
  });

  it('keeps the account when the code is wrong', async () => {
    deleteAccount.mockRejectedValueOnce(apiError('REAUTH_INVALID'));
    render(<OxyDeleteAccountPanel />);
    type('delete-account-confirm', 'ada');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    type('reauth-code', '000000');
    press('reauth-submit');

    await waitFor(() =>
      expect(alertText()).toBe("That didn't work. Check what you typed and try again."),
    );
    expect(screen.queryByText('Your account is deleted.')).toBeNull();
  });

  it('says a payment is still settling instead of a generic failure', async () => {
    deleteAccount.mockRejectedValueOnce(apiError('CHECKOUT_PAYMENT_SETTLING', 409));
    render(<OxyDeleteAccountPanel />);
    type('delete-account-confirm', 'ada');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    type('reauth-code', '123456');
    press('reauth-submit');

    await waitFor(() =>
      expect(alertText()).toBe(
        "A payment you made is still being processed. Wait until it's done, then delete your account.",
      ),
    );
  });

  it('sends a keyed account to Commons instead', () => {
    user = { id: 'user-1', username: 'ada', publicKey: '04ab' };
    render(<OxyDeleteAccountPanel />);
    expect(screen.getByText('Delete your account in Oxy Commons')).toBeTruthy();
    expect(screen.getByTestId('delete-account-keyed').textContent).toContain(
      'delete it in Oxy Commons',
    );
    expect(screen.queryByTestId('reauth-send-code')).toBeNull();
  });
});

describe('the password', () => {
  it('lets every password field be shown: new, repeat and the current one', () => {
    methods = { ...methods, hasPassword: true };
    render(<OxyPasswordPanel />);
    for (const id of ['password-new', 'password-repeat', 'reauth-password']) {
      const field = screen.getByTestId(id);
      expect([id, field.getAttribute('type'), field.getAttribute('data-revealable')]).toEqual([
        id,
        'password',
        'true',
      ]);
    }
  });

  it('names the sign-out-everywhere switch with its field label', () => {
    render(<OxyPasswordPanel />);
    const toggle = screen.getByTestId('password-sign-out-others');
    expect(toggle.closest('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Sign out everywhere else',
    );
  });

  it('sets a first one, confirmed with a code by email', async () => {
    const onDone = jest.fn();
    render(<OxyPasswordPanel onDone={onDone} />);
    expect(screen.getByText('Set a password')).toBeTruthy();
    expect(screen.queryByTestId('reauth-switch-method')).toBeNull();

    type('password-new', 'a long enough password');
    type('password-repeat', 'a long enough password');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    expect(oxyServices.auth.requestReauthCode).toHaveBeenCalledWith('change_password');
    type('reauth-code', '123456');
    press('reauth-submit');

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.password.set).toHaveBeenCalledWith({
      newPassword: 'a long enough password',
      reauth: { emailCode: { verificationId: 'r-1', code: '123456' } },
      revokeOtherSessions: false,
    });
  });

  it('changes it with the current one, and can sign out everywhere else', async () => {
    methods = { ...methods, hasPassword: true };
    render(<OxyPasswordPanel />);
    expect(screen.getByText('Change your password')).toBeTruthy();

    type('password-new', 'a brand new password');
    type('password-repeat', 'a brand new password');
    fireEvent.click(screen.getByTestId('password-sign-out-others'));
    type('reauth-password', 'the old password');
    press('reauth-submit');

    await waitFor(() =>
      expect(oxyServices.auth.password.set).toHaveBeenCalledWith({
        newPassword: 'a brand new password',
        reauth: { password: 'the old password' },
        revokeOtherSessions: true,
      }),
    );
  });

  it('offers nothing an account without an email or a password could confirm', () => {
    // No email to send a code to and no password to give: the API refuses a
    // set-password without one of them, so the panel never offers the email
    // code (it would go nowhere) or a "current password" that does not exist.
    methods = { ...methods, hasEmail: false, hasPassword: false };
    render(<OxyPasswordPanel />);
    expect(screen.getByText('Set a password')).toBeTruthy();
    expect(
      screen.getByText(
        'Add an email to sign in with a code or a link, and to get your account back if you forget your password.',
      ),
    ).toBeTruthy();
    for (const id of ['reauth-send-code', 'reauth-password', 'reauth-submit', 'password-new']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(oxyServices.auth.requestReauthCode).not.toHaveBeenCalled();
  });

  it('confirms with the password alone when the account has no email', () => {
    methods = { ...methods, hasEmail: false, hasPassword: true };
    render(<OxyPasswordPanel />);
    expect(screen.getByTestId('reauth-password')).toBeTruthy();
    expect(screen.queryByTestId('reauth-send-code')).toBeNull();
    expect(screen.queryByTestId('reauth-switch-method')).toBeNull();
  });

  it('refuses a short one or two that differ, before sending anything', () => {
    render(<OxyPasswordPanel />);
    type('password-new', 'short');
    type('password-repeat', 'short');
    press('reauth-send-code');
    expect(alertText()).toBe('Use at least 10 characters.');

    type('password-new', 'a long enough password');
    type('password-repeat', 'a different long one');
    press('reauth-send-code');
    expect(alertText()).toBe("The passwords don't match.");
    expect(oxyServices.auth.requestReauthCode).not.toHaveBeenCalled();
  });
});

describe('the authenticator app', () => {
  it('sets it up: QR and key, the first code, then the backup codes once', async () => {
    render(<OxyAuthenticatorPanel />);

    press('totp-set-up');
    expect((await screen.findByTestId('qrcode')).textContent).toBe(
      'otpauth://totp/Oxy:ada?secret=JBSWY3DPEHPK3PXP',
    );
    expect(screen.getByTestId('totp-progress').getAttribute('aria-label')).toBe(
      'Step 1 of 2, Authenticator app',
    );
    expect(screen.getByTestId('totp-secret').textContent).toBe('JBSW Y3DP EHPK 3PXP');

    type('totp-enroll-code', '123456');
    press('reauth-send-code');
    await screen.findByTestId('reauth-code');
    expect(oxyServices.auth.requestReauthCode).toHaveBeenCalledWith('totp');
    type('reauth-code', '111111');
    press('reauth-submit');

    const codes = await screen.findByTestId('totp-backup-codes');
    expect(oxyServices.auth.totp.confirm).toHaveBeenCalledWith('123456', {
      emailCode: { verificationId: 'r-1', code: '111111' },
    });
    expect(codes.querySelector('pre')?.textContent).toBe(BACKUP_CODES.join('\n'));
    // The account's sign-in methods are read again after the write.
    expect(refreshMethods).toHaveBeenCalled();
    expect(screen.getByTestId('totp-progress').getAttribute('aria-label')).toBe(
      'Step 2 of 2, Save your backup codes',
    );

    // The code block's own copy button, named in the account's language.
    const copy = screen.getByTestId('totp-backup-codes-copy');
    expect(copy.getAttribute('aria-label')).toBe('Copy codes');
    fireEvent.click(copy);
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(BACKUP_CODES.join('\n')));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Backup codes copied.'));
  });

  it('says so when the clipboard refuses the codes', async () => {
    copyText.mockRejectedValueOnce(new Error('denied'));
    methods = { ...methods, hasPassword: true, totpEnabled: true, backupCodesRemaining: 7 };
    render(<OxyAuthenticatorPanel />);
    press('totp-regenerate');
    type('reauth-password', 'pw');
    type('reauth-totp', '222222');
    press('reauth-submit');
    await screen.findByTestId('totp-backup-codes');
    // New codes for an authenticator that is on: no set-up progress.
    expect(screen.queryByTestId('totp-progress')).toBeNull();
    fireEvent.click(screen.getByTestId('totp-backup-codes-copy'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard'));
    expect(toast.success).not.toHaveBeenCalledWith('Backup codes copied.');
  });

  it('refuses a first code that is not 6 digits', async () => {
    render(<OxyAuthenticatorPanel />);
    press('totp-set-up');
    await screen.findByTestId('totp-enroll-code');
    press('reauth-send-code');
    expect(alertText()).toBe("That code isn't right. Try the current one.");
  });

  it("when on: new backup codes and turning it off, each with the app's code", async () => {
    methods = { ...methods, hasPassword: true, totpEnabled: true, backupCodesRemaining: 7 };
    const view = render(<OxyAuthenticatorPanel />);
    expect(screen.getByTestId('totp-remaining').textContent).toBe('7 backup codes left');

    press('totp-regenerate');
    type('reauth-password', 'pw');
    type('reauth-totp', '222222');
    press('reauth-submit');
    await screen.findByTestId('totp-backup-codes');
    expect(oxyServices.auth.totp.regenerateBackupCodes).toHaveBeenCalledWith({
      password: 'pw',
      totpCode: '222222',
    });
    view.unmount();

    const onDone = jest.fn();
    render(<OxyAuthenticatorPanel onDone={onDone} />);
    press('totp-disable');
    type('reauth-password', 'pw');
    // A backup code instead: ten characters in two groups of five, pasted with its dash.
    press('reauth-toggle-backup');
    expect(screen.getByTestId('reauth-totp').getAttribute('data-type')).toBe('alphanumeric');
    expect(screen.getByTestId('reauth-totp').getAttribute('data-length')).toBe('10');
    expect(screen.getByTestId('reauth-totp').getAttribute('data-group-every')).toBe('5');
    type('reauth-totp', 'abcde-fgh23');
    press('reauth-submit');
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(oxyServices.auth.totp.disable).toHaveBeenCalledWith({
      password: 'pw',
      totpCode: 'ABCDEFGH23',
    });
  });
});
