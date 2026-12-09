/**
 * The account screens built on the sign-in shell:
 *
 *  - `OxySignUpPanel` — username → email → code → signed in (every platform).
 *
 * The account's security panels (delete, password, authenticator) are the Bloom
 * account center's (`ui/OxyAccountCenter`, `AccountSecurity.test.bloom`).
 *
 * `oxyServices` is a double, so these assert what each step SENDS and when a
 * session is committed.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Linking } from 'react-native';
import type { LoginSessionResult } from '@oxy.so/contracts';

const SESSION: LoginSessionResult = {
  sessionId: 'sess-1',
  deviceId: 'dev-1',
  expiresAt: '2030-01-01T00:00:00.000Z',
  accessToken: 'access-1',
  deviceSecret: 'secret-1',
  user: { id: 'user-1', username: 'ada' },
};
const TICKET = 'T'.repeat(43);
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
  },
};
const handleWebSession = jest.fn(async (_session: unknown) => undefined);
const logout = jest.fn(async () => undefined);
let user: { id: string; username: string; publicKey?: string } | null = {
  id: 'user-1',
  username: 'ada',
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
    logout,
    user,
    accountDialogController: dialogController,
  }),
  useOptionalOxy: () => null,
}));

jest.mock('../../../src/ui/hooks/accountDialogSnapshot', () => ({
  __esModule: true,
  useAccountDialogSnapshot: () => snapshot,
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
import { clearSignInFlows } from '../../../src/ui/components/signIn/signInFlowStore';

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

/** From the username step to the email step, giving a date of birth on the way. */
const continueToEmail = async (dateOfBirth = ADULT_BIRTHDATE) => {
  press('signup-username-continue');
  await screen.findByTestId('signup-birthdate');
  type('signup-birthdate', dateOfBirth);
  press('signup-birthdate-continue');
  await screen.findByTestId('signup-email');
};

beforeEach(() => {
  jest.clearAllMocks();
  resetUsernameLookupBudget();
  user = { id: 'user-1', username: 'ada' };
  snapshot = { commonsAvailability: 'unknown' };
  isWebBrowserMock.mockReturnValue(true);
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
    type('signup-birthdate', ADULT_BIRTHDATE);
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
    expect(screen.getByText('Letters, numbers, - and _. No spaces.')).toBeTruthy();
  });

  it.each([
    ['ab', 'Use at least 3 characters.'],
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
    type('signup-birthdate', ADULT_BIRTHDATE);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells someone under 13 that a guardian comes next, and still creates the account', async () => {
    const onSignedIn = jest.fn();
    const dateOfBirth = bornYearsAgo(10);
    render(<OxySignUpPanel onSignedIn={onSignedIn} onSignIn={jest.fn()} />);
    type('signup-username', 'ada');
    press('signup-username-continue');
    await screen.findByTestId('signup-birthdate');
    type('signup-birthdate', dateOfBirth);
    expect(screen.getByTestId('signup-birthdate-guardian-note').textContent).toBe(
      'If you are under 13, your account needs a parent or guardian. You invite them right after creating it.',
    );
    // A teenager's date takes the note away again.
    type('signup-birthdate', bornYearsAgo(15));
    expect(screen.queryByTestId('signup-birthdate-guardian-note')).toBeNull();

    type('signup-birthdate', dateOfBirth);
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
    expect((screen.getByTestId('signup-birthdate') as HTMLInputElement).value).toBe(
      ADULT_BIRTHDATE,
    );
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
});
