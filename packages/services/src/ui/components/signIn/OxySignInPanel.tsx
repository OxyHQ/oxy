/**
 * THE Oxy sign-in screen. The account dialog every Oxy app opens and the
 * auth.oxy.so page render this one component; only where it is mounted
 * differs (`host`). Sign-in happens IN it, on every origin: no window opens.
 *
 *   picker        a returning device: "Choose an account", then "Use another account"
 *   identifier    the header (what an Oxy account is, naming the host app when the
 *                 dialog knows it), the Commons way in, and "Email or username"
 *                 with its Continue, then a Create account button. On the web,
 *                 from `md`, the screen is Bloom `AuthCard`'s
 *                 split card and the Commons way in is the embedded QR over its
 *                 photo carousel, in the right column (the account dialog grows to
 *                 that card); below `md` it is "Continue with Oxy" at the top. A
 *                 native app on a computer (OxyOS, macOS) is the same as the web:
 *                 it shows the QR a phone scans. On a phone it is "Continue with
 *                 Oxy" ("Get Commons" without Commons).
 *   check-email   one email carries a code and a link. The code is typed here: 6
 *                 digits, or — "Does your code have letters?" — the 10-character
 *                 long code an account past its daily guessing ceiling is sent
 *                 (the start response does not say which, by design); meanwhile
 *                 the screen asks whether the link was opened in this browser,
 *                 and signs in when it was.
 *   choose        the email holds several accounts, and the code or the link just
 *                 proved it: which one signs in (a username never gets here).
 *   password      the alternative for an account that has one.
 *   second-factor the authenticator's code, or a backup code, when the account has one.
 *
 * Every answer is the same whether or not the account exists: the email step
 * says "if an account matches".
 */

import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { AuthMediaCarousel } from '@oxy.so/bloom/auth-card';
import { Button } from '@oxy.so/bloom/button';
import { Divider } from '@oxy.so/bloom/divider';
import { useTheme } from '@oxy.so/bloom/theme';
import { toast } from '@oxy.so/bloom/toast';
import { Text } from '@oxy.so/bloom/typography';
import { isRateLimitError } from '@oxy.so/core';
import type { SwitcherContextRow } from '@oxy.so/core/session';
import type {
  EmailSignInAccountOption,
  EmailSignInStepResult,
  LoginResult,
} from '@oxy.so/contracts';
import {
  EMAIL_CODE_LENGTH,
  EMAIL_SIGNIN_LONG_CODE_LENGTH,
  PASSWORD_MAX_LENGTH,
  SIGN_IN_ERROR_CODES,
  SIGN_IN_IDENTIFIER_MAX_LENGTH,
  TOTP_DIGITS,
  isEmailSignInChooseAccount,
  isSecondFactorRequired,
} from '@oxy.so/contracts/client';
import { useOxy } from '../../context/oxyRuntimeContext';
import { useAccountDialogSnapshot } from '../../hooks/accountDialogSnapshot';
import { useDeviceSwitcher } from '../../hooks/useDeviceSwitcher';
import { useI18n } from '../../hooks/useI18n';
import { useSurfaceFrameWidth } from '../../hooks/useSurfaceFrameWidth';
import { getCommonsAcquisitionUrl } from '../../utils/commonsStoreLinks';
import { resolveSignInDevice } from '../../utils/signInDevice';
import { SubtleLink } from '../authChooser/primitives';
import { useAccountDialogHost } from '../accountDialogHost';
import { SIGN_IN_SLIDES } from './artwork';
import { InlineCommonsQr } from './InlineCommonsQr';
import { OxyAccountPicker } from './OxyAccountPicker';
import {
  OxyAuthScreen,
  OxyAuthScreenHeader,
  OxyAuthSplit,
  OxyAuthTerms,
  useAuthSplitColumns,
} from './OxyAuthScreen';
import { OxyEmailAccountChoice } from './OxyEmailAccountChoice';
import {
  AccountFlowAction,
  AccountFlowCodeField,
  AccountFlowField,
  AccountFlowNotice,
  BACKUP_CODE_LENGTH,
  isCompleteSecondFactorCode,
  isCompleteSignInCode,
} from './accountFlowParts';
import {
  installFlowSession,
  readSignInFlow,
  useInstallFailure,
  writeSignInFlow,
  type InstallingFlow,
} from './signInFlowStore';
import type { SetupSignInContext } from '../../session/setupSignIn';
import { resolveSignInMethods } from './signInMethods';
import { describeApiError, errorCode, retryAfterSeconds } from '../../utils/apiErrorMessage';
import { withoutWhitespace } from '../../utils/withoutWhitespace';

/** Bloom `AuthCard`'s split card width, which the account dialog grows to for it. */
const SPLIT_WIDTH = 880;
/** How often the check-email step asks whether the link was opened in this browser. */
export const EMAIL_SIGNIN_POLL_MS = 2000;
/** How long after an email "Send a new email" waits. */
export const EMAIL_RESEND_COOLDOWN_SECONDS = 30;

/** What the dialog keeps of this screen across a remount (`signInFlowStore`). */
interface SavedSignInFlow extends InstallingFlow {
  step: Step;
  identifier: string;
  showForm: boolean;
  useBackupCode: boolean;
  /** The code field takes the 10-character long code ("Does your code have letters?"). */
  longCode: boolean;
  /** When "Send a new email" may be pressed again (ms). */
  resendUntil: number;
}
const SIGN_IN_FLOW_KEY = 'signin';

/** What the dialog was opened for: signing in, or adding an account to a signed-in app. */
interface SignInOpening {
  adding: boolean;
}
const OPENING_KEY = 'signin-opening';

type Step =
  | { name: 'start' }
  | { name: 'check-email'; identifier: string; requestId: string; requestSecret: string }
  | {
      name: 'choose';
      identifier: string;
      requestId: string;
      requestSecret: string;
      accounts: EmailSignInAccountOption[];
    }
  | { name: 'password'; identifier: string }
  | { name: 'second-factor'; challengeId: string; identifier: string };

/**
 * Where a sign-in the server accepted goes when its session could not be
 * installed: its request or challenge is spent, so the step that held it has
 * nothing left to send, and the person starts again.
 */
function afterSpent(step: Step): Step {
  return 'requestId' in step || 'challengeId' in step ? { name: 'start' } : step;
}

/** `step` as it is drawn: a request that has signed in is spent, its secret of no more use. */
function withoutSecret(step: Step): Step {
  return 'requestSecret' in step ? { ...step, requestSecret: '' } : step;
}

export interface OxySignInPanelProps {
  /** This screen signed the origin in. */
  onSignedIn: () => void;
  /** Start creating an account from the identifier step. */
  onCreateAccount: () => void;
  /** An email or username to pre-fill, skipping the picker (a re-authentication). */
  loginHint?: string;
  /** The app being continued to, when there is one. */
  appName?: string | null;
  /**
   * `dialog` — inside the account dialog, which the controller closes itself
   * once a request it runs signs in, and where a request shows in place.
   * `page`   — a page of its own (auth.oxy.so): a request opens the dialog to
   * show it, and its completion is reported through `onSignedIn` too.
   */
  host?: 'dialog' | 'page';
}

export const OxySignInPanel: React.FC<OxySignInPanelProps> = ({
  onSignedIn,
  onCreateAccount,
  loginHint,
  appName = null,
  host = 'page',
}) => {
  const theme = useTheme();
  const { t } = useI18n();
  const hostDialog = useAccountDialogHost();
  // A prop wins; otherwise the hosting app's `OxyProvider`. Blank names none.
  const resolvedAppName = (appName ?? hostDialog.appName)?.trim() || null;
  const {
    accountDialogController: controller,
    openAccountDialog,
    oxyServices,
    handleWebSession,
  } = useOxy();
  const snapshot = useAccountDialogSnapshot(controller);
  const { principals, activeContext } = useDeviceSwitcher();

  const device = resolveSignInDevice();
  const methods = resolveSignInMethods({
    device,
    commonsAvailability: snapshot.commonsAvailability,
  });

  // In the dialog the step outlives a remount of this screen (the responsive
  // surface swaps its tree at `md`): it is restored from, and saved to, the
  // flow store the dialog's controller owns.
  const flowOwner = host === 'dialog' ? controller : null;
  const [saved] = useState(() => readSignInFlow<SavedSignInFlow>(flowOwner, SIGN_IN_FLOW_KEY));
  const [showForm, setShowForm] = useState(saved?.showForm ?? Boolean(loginHint));
  const [step, setStep] = useState<Step>(saved?.step ?? { name: 'start' });
  const [identifier, setIdentifier] = useState(saved?.identifier ?? loginHint ?? '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [secondFactorCode, setSecondFactorCode] = useState('');
  const [useBackupCode, setUseBackupCode] = useState(saved?.useBackupCode ?? false);
  const [longCode, setLongCode] = useState(saved?.longCode ?? false);
  const [pending, setPending] = useState(false);
  // The session this screen obtained is being installed, or has been. The step
  // stays as it is until the host closes the screen, but it is over: nothing in
  // it may be pressed, and its spent request is never asked about again.
  const [finishing, setFinishing] = useState(saved?.installing !== undefined);
  const [choosingId, setChoosingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rateLimitSeconds, setRateLimitSeconds] = useState(0);
  const [resendSeconds, setResendSeconds] = useState(() =>
    saved ? Math.max(0, Math.ceil((saved.resendUntil - Date.now()) / 1000)) : 0,
  );

  useEffect(() => {
    // `finish` saved the step it ended on: a countdown tick must not replace it.
    if (finishing) return;
    writeSignInFlow(flowOwner, SIGN_IN_FLOW_KEY, {
      step,
      identifier,
      showForm,
      useBackupCode,
      longCode,
      resendUntil: Date.now() + resendSeconds * 1000,
    } satisfies SavedSignInFlow);
  }, [flowOwner, step, identifier, showForm, useBackupCode, longCode, resendSeconds, finishing]);
  // Latched for as long as the dialog is open: the sign-in it runs gives this
  // app a session, and that is not somebody adding another account.
  const [opening] = useState<SignInOpening>(
    () =>
      readSignInFlow<SignInOpening>(flowOwner, OPENING_KEY) ?? {
        adding: host === 'dialog' && snapshot.hasSession,
      },
  );
  useEffect(() => {
    writeSignInFlow(flowOwner, OPENING_KEY, opening, { untilReopened: true });
  }, [flowOwner, opening]);
  const busy = pending || finishing;
  const blocked = busy || rateLimitSeconds > 0;

  // The countdown after a 429: one tick a second until the person may retry.
  useEffect(() => {
    if (rateLimitSeconds <= 0) return;
    const timer = setTimeout(
      () => setRateLimitSeconds((seconds) => Math.max(0, seconds - 1)),
      1000,
    );
    return () => clearTimeout(timer);
  }, [rateLimitSeconds]);

  // The wait before another email may be asked for.
  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = setTimeout(() => setResendSeconds((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendSeconds]);

  // On a page, a request the controller runs (the embedded QR, or one shown in
  // the dialog opened over it) finishes the page's sign-in too. Only one that
  // STARTED here: a completion already on the controller is somebody else's.
  const [mountedAttempt] = useState(snapshot.signIn.attempt);
  const completedHere =
    snapshot.signIn.phase === 'completed' && snapshot.signIn.attempt !== mountedAttempt;
  useEffect(() => {
    if (host === 'page' && completedHere) onSignedIn();
  }, [host, completedHere, onSignedIn]);

  /** Show the request a controller call just started — the dialog is where it lives. */
  const showRequest = useCallback(() => {
    if (host === 'page') openAccountDialog('qr');
  }, [host, openAccountDialog]);

  const continueWithOxy = () => {
    void controller?.signInWithOxy();
    showRequest();
  };
  const getCommons = () => {
    Promise.resolve()
      .then(() => Linking.openURL(getCommonsAcquisitionUrl()))
      .catch(() => toast.error(t('accountSwitcher.linkOpenFailed')));
  };

  const fail = useCallback(
    (reason: unknown) => {
      if (isRateLimitError(reason)) setRateLimitSeconds(retryAfterSeconds(reason));
      else setError(describeApiError(reason, t));
    },
    [t],
  );

  // One sign-in ends once: the typed code and the opened link can race.
  const finishingRef = useRef(finishing);
  // How this sign-in's first factor went, for a platform's setup store
  // (`SetupSignInContext`): kept only until the sign-in commits or fails, so
  // the password typed is held no longer than the request that uses it.
  const firstFactorRef = useRef<SetupSignInContext | null>(null);
  useEffect(
    () => () => {
      firstFactorRef.current = null;
    },
    [],
  );
  /** The session obtained could not be installed: free the screen, on a step it can act on. */
  const notInstalled = useCallback(() => {
    finishingRef.current = false;
    setFinishing(false);
    setShowForm(true);
    setStep(afterSpent);
  }, []);
  const finish = useCallback(
    async (
      result: EmailSignInStepResult,
      from: string,
      request?: { requestId: string; requestSecret: string },
    ): Promise<void> => {
      if (finishingRef.current) return;
      if (isEmailSignInChooseAccount(result)) {
        if (!request) return;
        setError(null);
        setNotice(null);
        setStep({
          name: 'choose',
          identifier: from,
          requestId: request.requestId,
          requestSecret: request.requestSecret,
          accounts: result.accounts,
        });
        return;
      }
      if (isSecondFactorRequired(result)) {
        setError(null);
        setSecondFactorCode('');
        setUseBackupCode(false);
        setStep({ name: 'second-factor', challengeId: result.challengeId, identifier: from });
        return;
      }
      finishingRef.current = true;
      setFinishing(true);
      const shown = readSignInFlow<SavedSignInFlow>(flowOwner, SIGN_IN_FLOW_KEY);
      const setup = firstFactorRef.current ?? undefined;
      firstFactorRef.current = null;
      try {
        await installFlowSession(
          flowOwner,
          SIGN_IN_FLOW_KEY,
          shown && { ...shown, step: withoutSecret(shown.step) },
          () => handleWebSession(result as LoginResult, setup),
        );
      } catch (reason) {
        notInstalled();
        throw reason;
      }
      onSignedIn();
    },
    [handleWebSession, onSignedIn, flowOwner, notInstalled],
  );
  useInstallFailure(saved?.installing, (reason) => {
    notInstalled();
    fail(reason);
  });

  /** Send the sign-in email and show "Check your email". */
  const startEmail = (name: string) => {
    if (blocked) return;
    setShowForm(true);
    setError(null);
    setNotice(null);
    setPending(true);
    oxyServices.auth.email
      .start(name)
      .then((started) => {
        if (started.retryLater) {
          setError(t('signin.checkEmail.retryLater'));
          return;
        }
        setCode('');
        setResendSeconds(EMAIL_RESEND_COOLDOWN_SECONDS);
        // A resend keeps the field as the person set it; a new request starts at 6 digits.
        if (step.name === 'check-email') setNotice(t('signin.checkEmail.resent'));
        else setLongCode(false);
        setStep({
          name: 'check-email',
          identifier: name,
          requestId: started.requestId,
          requestSecret: started.requestSecret,
        });
      })
      .catch(fail)
      .finally(() => setPending(false));
  };

  const submitIdentifier = () => {
    const name = identifier.trim();
    if (!name) {
      setError(t('signin.identifier.required'));
      return;
    }
    startEmail(name);
  };

  const submitCode = (typed: string) => {
    if (step.name !== 'check-email' || blocked) return;
    if (!isCompleteSignInCode(typed)) {
      setError(t('signin.errors.codeInvalid'));
      return;
    }
    const request = step;
    setError(null);
    setNotice(null);
    setPending(true);
    firstFactorRef.current = { method: 'emailCode' };
    oxyServices.auth.email
      .confirm({
        requestId: request.requestId,
        requestSecret: request.requestSecret,
        code: typed.trim(),
      })
      .then((result) => finish(result, request.identifier, request))
      .catch((reason: unknown) => {
        setCode('');
        fail(reason);
      })
      .finally(() => setPending(false));
  };

  const chooseAccount = (account: EmailSignInAccountOption) => {
    if (step.name !== 'choose' || blocked) return;
    const request = step;
    const name = account.username ?? request.identifier;
    setError(null);
    setPending(true);
    setChoosingId(account.id);
    firstFactorRef.current = { method: 'emailCode' };
    oxyServices.auth.email
      .choose({
        requestId: request.requestId,
        requestSecret: request.requestSecret,
        userId: account.id,
      })
      .then((result) => finish(result, name))
      .catch(fail)
      .finally(() => {
        setPending(false);
        setChoosingId(null);
      });
  };

  const submitPassword = () => {
    if (step.name !== 'password' || blocked) return;
    if (!password) {
      setError(t('signin.password.required'));
      return;
    }
    const name = step.identifier;
    setError(null);
    setPending(true);
    firstFactorRef.current = { method: 'password', password };
    oxyServices.auth.password
      .signIn({ identifier: name, password })
      .then((result) => finish(result, name))
      .catch((reason: unknown) => {
        firstFactorRef.current = null;
        fail(reason);
      })
      .finally(() => setPending(false));
  };

  const submitSecondFactor = (typed: string) => {
    if (step.name !== 'second-factor' || blocked) return;
    const value = typed.trim();
    if (!isCompleteSecondFactorCode(value, useBackupCode)) {
      setError(t('signin.errors.secondFactorInvalid'));
      return;
    }
    const challenge = step;
    setError(null);
    setPending(true);
    oxyServices.auth
      .completeSecondFactor({ challengeId: challenge.challengeId, code: value })
      .then((session) => finish(session, challenge.identifier))
      .catch((reason: unknown) => {
        setSecondFactorCode('');
        fail(reason);
      })
      .finally(() => setPending(false));
  };

  // The poll below finishes through the latest `finish` without restarting
  // when a parent re-renders with a new `onSignedIn`.
  const finishRef = useRef(finish);
  const failRef = useRef(fail);
  useEffect(() => {
    finishRef.current = finish;
    failRef.current = fail;
  }, [finish, fail]);

  // While "Check your email" shows, ask whether the link was opened in this
  // browser; stop when the step goes, and on a request that is gone. Not while a
  // typed code is being checked or its session installed: that spends the
  // request, and asking about it then is a 401. A session the server handed over
  // is always committed, even if the step went away meanwhile: the request is
  // spent, so it would otherwise be lost.
  const emailRequest = step.name === 'check-email' ? step : null;
  const requestId = emailRequest?.requestId ?? null;
  const requestSecret = emailRequest?.requestSecret ?? null;
  const requestIdentifier = emailRequest?.identifier ?? '';
  useEffect(() => {
    if (!requestId || !requestSecret || busy) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (stopped) return;
      const collected = await oxyServices.auth.email
        .collect({ requestId, requestSecret })
        .catch((reason: unknown) =>
          // A spent, expired or unknown request never approves: stop asking.
          errorCode(reason) === SIGN_IN_ERROR_CODES.requestInvalid ? ('gone' as const) : null,
        );
      if (collected === 'gone') return;
      if (collected && !('status' in collected)) {
        firstFactorRef.current = { method: 'emailCode' };
        await finishRef
          .current(collected, requestIdentifier, { requestId, requestSecret })
          .catch((reason: unknown) => failRef.current(reason));
        return;
      }
      if (!stopped) timer = setTimeout(() => void poll(), EMAIL_SIGNIN_POLL_MS);
    };
    timer = setTimeout(() => void poll(), EMAIL_SIGNIN_POLL_MS);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [requestId, requestSecret, requestIdentifier, oxyServices, busy]);

  const backToIdentifier = () => {
    setError(null);
    setNotice(null);
    setCode('');
    setLongCode(false);
    setPassword('');
    setStep({ name: 'start' });
  };
  const toPassword = (name: string) => {
    setError(null);
    setNotice(null);
    setPassword('');
    setStep({ name: 'password', identifier: name });
  };

  // A returning device starts at WHO. Not while adding an account from inside
  // a signed-in app: the rows are the accounts it would add.
  const pickerAllowed = host === 'dialog' ? !snapshot.hasSession : activeContext !== null;
  const selectContext = async (context: SwitcherContextRow) => {
    const outcome = await controller
      ?.chooseContext(context.contextId)
      .catch(() => 'failed' as const);
    switch (outcome) {
      case 'switched':
        // The switch opened the new account's store; nothing here to clear.
        onSignedIn();
        return;
      case 'current':
        onSignedIn();
        return;
      case 'signing-in':
        // The request for that account is running; it shows where requests do.
        showRequest();
        return;
      case 'failed':
        // The pair could not be activated as it stands: sign in as it explicitly.
        if (context.handle) {
          setIdentifier(context.handle);
          setShowForm(true);
        } else {
          toast.error(t('accountSwitcher.toasts.activateFailed'));
        }
        return;
      default:
        return;
    }
  };

  // The picker is only ever where a sign-in starts. The device's accounts can
  // arrive later — this very sign-in registers its account on the device — and
  // must never replace a step in progress: a row pressed there starts another
  // sign-in, whose QR took over the dialog while the first one was completing.
  const showsPicker = pickerAllowed && !showForm && step.name === 'start' && principals.length > 0;
  // The web screen is the split card from `md`. In the account dialog it grows
  // the dialog to that card; below `md` the dialog is a bottom sheet, which a
  // width does not touch.
  const splits = methods.commons === 'qr';
  const splitColumns = useAuthSplitColumns();
  useSurfaceFrameWidth(host === 'dialog' && !showsPicker && splits ? SPLIT_WIDTH : null);

  if (showsPicker) {
    return (
      <OxyAccountPicker
        principals={principals}
        appName={resolvedAppName}
        signedOut={!snapshot.hasSession}
        pendingContextId={snapshot.activatingContextId}
        isLoading={snapshot.activatingContextId !== null}
        onSelectContext={(context) => void selectContext(context)}
        onUseAnother={() => {
          setIdentifier('');
          setShowForm(true);
        }}
      />
    );
  }

  // A 429 is not something the person typed wrong: it is a wait, counted down
  // in a notice above the action it holds back, never the field's error.
  const rateLimitNotice =
    rateLimitSeconds > 0 ? (
      <AccountFlowNotice type="warning" testID="signin-rate-limit">
        {t('signin.errors.rateLimited', { seconds: rateLimitSeconds })}
      </AccountFlowNotice>
    ) : null;
  const clearError = () => {
    if (error) setError(null);
  };

  let form: React.ReactNode;
  switch (step.name) {
    case 'check-email': {
      const request = step;
      form = (
        <OxyAuthScreen inSplit={splits}>
          <OxyAuthScreenHeader
            title={t('signin.checkEmail.title')}
            description={t('signin.checkEmail.description', { identifier: request.identifier })}
          />
          <AccountFlowCodeField
            key={longCode ? 'long' : 'digits'}
            label={t('signin.checkEmail.codeLabel')}
            value={code}
            onChange={(value) => {
              setCode(value);
              clearError();
            }}
            onComplete={submitCode}
            error={error}
            disabled={blocked}
            length={longCode ? EMAIL_SIGNIN_LONG_CODE_LENGTH : EMAIL_CODE_LENGTH}
            type={longCode ? 'alphanumeric' : 'numeric'}
            groupEvery={longCode ? EMAIL_SIGNIN_LONG_CODE_LENGTH / 2 : undefined}
            hint={t('signin.checkEmail.codeHint')}
            testID="signin-code"
          />
          <SubtleLink
            label={
              longCode
                ? t('signin.checkEmail.codeDigitsOnly')
                : t('signin.checkEmail.codeHasLetters')
            }
            onPress={() => {
              setLongCode(!longCode);
              setCode('');
              setError(null);
            }}
            disabled={busy}
            testID="signin-code-letters"
          />
          {notice ? <AccountFlowNotice testID="signin-notice">{notice}</AccountFlowNotice> : null}
          {rateLimitNotice}
          <AccountFlowAction
            label={t('signin.actions.continue')}
            onPress={() => submitCode(code)}
            pending={busy}
            disabled={rateLimitSeconds > 0}
            testID="signin-code-continue"
          />
          <View style={styles.links}>
            <SubtleLink
              label={
                resendSeconds > 0
                  ? t('signin.checkEmail.resendIn', { seconds: resendSeconds })
                  : t('signin.checkEmail.resend')
              }
              onPress={() => startEmail(request.identifier)}
              disabled={blocked || resendSeconds > 0}
              testID="signin-resend"
            />
            <SubtleLink
              label={t('signin.checkEmail.usePassword')}
              onPress={() => toPassword(request.identifier)}
              disabled={busy}
              testID="signin-use-password"
            />
            <SubtleLink
              label={t('signin.checkEmail.differentAccount')}
              onPress={backToIdentifier}
              disabled={busy}
              testID="signin-different-account"
            />
          </View>
        </OxyAuthScreen>
      );
      break;
    }
    case 'choose': {
      const request = step;
      form = (
        <OxyAuthScreen inSplit={splits}>
          <OxyAuthScreenHeader
            title={t('signin.emailAccounts.title')}
            description={t('signin.emailAccounts.description', {
              identifier: request.identifier,
            })}
          />
          <OxyEmailAccountChoice
            accounts={request.accounts}
            onChoose={chooseAccount}
            pendingId={choosingId}
            disabled={blocked}
          />
          {error ? (
            <AccountFlowNotice type="error" testID="signin-choose-error">
              {error}
            </AccountFlowNotice>
          ) : null}
          {rateLimitNotice}
          <View style={styles.links}>
            <SubtleLink
              label={t('signin.checkEmail.differentAccount')}
              onPress={backToIdentifier}
              disabled={busy}
              testID="signin-different-account"
            />
          </View>
        </OxyAuthScreen>
      );
      break;
    }
    case 'password': {
      const request = step;
      form = (
        <OxyAuthScreen inSplit={splits}>
          <OxyAuthScreenHeader
            title={t('signin.password.title')}
            description={request.identifier}
          />
          <AccountFlowField
            label={t('signin.password.label')}
            value={password}
            onChange={(value) => {
              setPassword(value);
              clearError();
            }}
            onSubmit={submitPassword}
            error={error}
            disabled={blocked}
            autoComplete="current-password"
            secureTextEntry
            maxLength={PASSWORD_MAX_LENGTH}
            testID="signin-password"
          />
          {rateLimitNotice}
          <AccountFlowAction
            label={t('signin.actions.continue')}
            onPress={submitPassword}
            pending={busy}
            disabled={rateLimitSeconds > 0}
            testID="signin-password-continue"
          />
          <View style={styles.links}>
            <SubtleLink
              label={t('signin.password.forgot')}
              onPress={() => startEmail(request.identifier)}
              disabled={blocked}
              testID="signin-password-forgot"
            />
            <SubtleLink
              label={t('signin.checkEmail.differentAccount')}
              onPress={backToIdentifier}
              disabled={busy}
              testID="signin-different-account"
            />
          </View>
        </OxyAuthScreen>
      );
      break;
    }
    case 'second-factor':
      form = (
        <OxyAuthScreen inSplit={splits}>
          <OxyAuthScreenHeader
            title={t('signin.secondFactor.title')}
            description={
              useBackupCode
                ? t('signin.secondFactor.backupDescription')
                : t('signin.secondFactor.description')
            }
          />
          <AccountFlowCodeField
            key={useBackupCode ? 'backup' : 'totp'}
            label={
              useBackupCode ? t('signin.secondFactor.backupLabel') : t('signin.secondFactor.label')
            }
            value={secondFactorCode}
            onChange={(value) => {
              setSecondFactorCode(value);
              clearError();
            }}
            onComplete={submitSecondFactor}
            error={error}
            disabled={blocked}
            length={useBackupCode ? BACKUP_CODE_LENGTH : TOTP_DIGITS}
            type={useBackupCode ? 'alphanumeric' : 'numeric'}
            groupEvery={useBackupCode ? BACKUP_CODE_LENGTH / 2 : undefined}
            testID="signin-second-factor"
          />
          {rateLimitNotice}
          <AccountFlowAction
            label={t('signin.actions.continue')}
            onPress={() => submitSecondFactor(secondFactorCode)}
            pending={busy}
            disabled={rateLimitSeconds > 0}
            testID="signin-second-factor-continue"
          />
          <View style={styles.links}>
            <SubtleLink
              label={
                useBackupCode
                  ? t('signin.secondFactor.useAuthenticator')
                  : t('signin.secondFactor.useBackup')
              }
              onPress={() => {
                setUseBackupCode(!useBackupCode);
                setSecondFactorCode('');
                setError(null);
              }}
              disabled={busy}
              testID="signin-toggle-backup"
            />
            <SubtleLink
              label={t('signin.checkEmail.differentAccount')}
              onPress={backToIdentifier}
              disabled={busy}
              testID="signin-different-account"
            />
          </View>
        </OxyAuthScreen>
      );
      break;
    default: {
      const adding = opening.adding && snapshot.hasSession;
      const title = adding ? t('signin.addAccountTitle') : t('signin.title');
      const description = adding
        ? t('signin.addAccountSubtitle')
        : resolvedAppName
          ? t('signin.oneAccountInApp', { app: resolvedAppName })
          : t('signin.oneAccount');

      const continueWithOxyButton = (
        <Button
          appearance="outline"
          tone="neutral"
          size="lg"
          fullWidth
          onPress={continueWithOxy}
          testID="continue-with-oxy"
        >
          {t('accountSwitcher.continueWithOxy')}
        </Button>
      );
      const divider = <Divider>{t('signin.orContinueWith')}</Divider>;

      form = (
        <OxyAuthScreen inSplit={splits}>
          <OxyAuthScreenHeader title={title} description={description} />

          {/* The Commons way in, then the email. On the web from `md` the QR
              beside the form IS the Commons way in; below `md` this screen is
              the phone a QR would be scanned with. */}
          {splits ? (
            <View style={splitColumns ? styles.hidden : styles.commonsFirst}>
              {continueWithOxyButton}
              {divider}
            </View>
          ) : null}
          {methods.commons === 'continue' ? (
            <View style={styles.stack}>
              {continueWithOxyButton}
              {divider}
            </View>
          ) : null}
          {methods.commons === 'get-commons' ? (
            <View style={styles.stack}>
              <Text style={[styles.note, { color: theme.colors.textSecondary }]}>
                {t('accountSwitcher.commonsNotInstalled')}
              </Text>
              <Button
                appearance="outline"
                tone="neutral"
                size="lg"
                fullWidth
                onPress={getCommons}
                testID="get-commons-button"
              >
                {t('accountSwitcher.getCommons')}
              </Button>
              {divider}
            </View>
          ) : null}

          <View style={styles.stack}>
            <AccountFlowField
              label={t('signin.identifier.label')}
              value={identifier}
              onChange={(value) => {
                setIdentifier(withoutWhitespace(value));
                setShowForm(true);
                clearError();
              }}
              onSubmit={submitIdentifier}
              error={error}
              disabled={blocked}
              placeholder={t('signin.identifier.placeholder')}
              autoComplete="username"
              keyboardType="email-address"
              maxLength={SIGN_IN_IDENTIFIER_MAX_LENGTH}
              autoFocus={device !== 'phone'}
              testID="signin-identifier"
            />
            {rateLimitNotice}
            <AccountFlowAction
              label={t('signin.actions.continue')}
              onPress={submitIdentifier}
              pending={busy}
              disabled={rateLimitSeconds > 0}
              testID="signin-identifier-continue"
            />
            <Divider>{t('signin.or')}</Divider>
            <Button
              appearance="outline"
              tone="neutral"
              size="lg"
              fullWidth
              onPress={onCreateAccount}
              accessibilityLabel={t('signin.createAccount')}
              testID="create-account-link"
            >
              {t('signin.createAccount')}
            </Button>
          </View>
          <OxyAuthTerms />
        </OxyAuthScreen>
      );
    }
  }

  if (!splits) return <>{form}</>;
  return (
    <OxyAuthSplit
      bare={host === 'dialog'}
      aside={
        <>
          <AuthMediaCarousel slides={SIGN_IN_SLIDES} style={StyleSheet.absoluteFill} />
          {step.name === 'start' ? <InlineCommonsQr controller={controller} /> : null}
        </>
      }
    >
      {form}
    </OxyAuthSplit>
  );
};

const styles = StyleSheet.create({
  hidden: { display: 'none' },
  commonsFirst: { gap: 24 },
  stack: {
    gap: 12,
  },
  links: {
    gap: 4,
  },
  note: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
});
