/**
 * OxyAuthChooser — the account switcher + sign-in/sign-up surface, WITHOUT
 * any dialog chrome.
 *
 * A thin React Native binding over the headless `AccountDialogController` in
 * `@oxy.so/core` (bound via `useSyncExternalStore`) — the same data/state
 * machine {@link OxyAccountDialogScreen} renders, extracted so it can be mounted in
 * TWO places: wrapped in Bloom's `<Dialog>` by `OxyAccountDialogScreen` (the normal
 * in-app surface), and mountable bare by any other host — same chooser, two
 * completion strategies via the `onComplete` prop. Neither host duplicates view
 * logic.
 *
 * This file owns WIRING only: the controller binding, the action handlers, and
 * which view module renders. Every view lives in `./authChooser/`, one
 * responsibility each:
 *
 *  - `accounts`, `add` / `signin` → `OxySignInPanel` — THE sign-in screen, the one
 *    auth.oxy.so renders too: the device's accounts, then the Commons way in
 *    (the embedded QR, or "Continue with Oxy"), then an email or username —
 *    a code or link by email, a password, the authenticator — all in place.
 *  - `qr` → `SignInRequestView` — the ACTIVE REQUEST: the controller-bound
 *    wiring over the shared, presentational `OxySignInRequestSurface` (the same
 *    component the auth.oxy.so IdP mounts from its OAuth-bound request). It maps
 *    `snapshot.signIn` onto that surface's props; alternatives stay behind
 *    "Having trouble?" until the chosen route reports `routeFailed`.
 *  - `signup` → `OxySignUpPanel` — account creation, in place: a username, an
 *    email and its code (Commons stays the recommended way to hold a key).
 *
 * The signed-in account menu (the `accounts` view) is the services' Bloom package's
 * `OxyAccountMenu` (`ui/OxyAccountSheet`): here that view falls back to the
 * sign-in panel, which lists the device's accounts first.
 */

import type React from 'react';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { toast } from '@oxy.so/bloom/toast';
import { useOxy } from '../context/oxyRuntimeContext';
import { useI18n } from '../hooks/useI18n';
import { getCommonsAcquisitionUrl } from '../utils/commonsStoreLinks';
import SignInRequestView from './authChooser/SignInRequestView';
import { signInFailureMessage } from './authChooser/signInFailureMessage';
import type { SignInAlternatives } from './authChooser/types';
import { EMPTY_ACCOUNT_DIALOG_SNAPSHOT } from '../hooks/accountDialogSnapshot';
import { OxySignInPanel } from './signIn/OxySignInPanel';
import { OxySignUpPanel } from './signIn/OxySignUpPanel';

/**
 * The last sign-in attempt whose failure was toasted, per controller.
 *
 * Module-level, not per subscription: a failure is ONE event. Remounting the
 * chooser (or re-subscribing to the same controller) must not report it again,
 * while a NEW attempt that fails with the very same message must. The attempt
 * identity is what tells those apart; the message text cannot.
 */
const toastedFailureAttempt = new WeakMap<object, number>();

export interface OxyAuthChooserProps {
  /** Called after a completed switch, sign-in, or sign-up. */
  onComplete?: () => void;
}

/**
 * The account switcher + sign-in/sign-up chooser. Mounted by `OxyAccountDialogScreen`
 * (wrapped in Bloom's `<Dialog>`), and bare by a platform's own card
 * (`OxySurfaceFrame`, OxyOS's login screen). `onComplete` reports what the
 * chooser itself completes (a password or code sign-in, a sign-up, a switch); a
 * sign-in the controller runs (the QR, "Continue with Oxy") completes through
 * the provider, so a bare host follows the signed-in account.
 */
const OxyAuthChooser: React.FC<OxyAuthChooserProps> = ({ onComplete }) => {
  const { accountDialogController: controller } = useOxy();
  const { t } = useI18n();

  // Bind the headless controller. `getSnapshot` returns a stable reference
  // between changes, so it is `useSyncExternalStore`-safe. Guard the no-provider
  // loading state (`controller` is `null`) with an inert store.
  //
  // The subscribe callback ALSO toasts sign-in device-flow failures (poll /
  // socket / popup-cancel land on `signIn` asynchronously) at the notification
  // site — an EVENT callback, not render/effect — deduped per attempt, NEVER an
  // inline banner in the request view (owner mandate).
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!controller) return () => undefined;
      const maybeToastSignInError = () => {
        const { signIn } = controller.getSnapshot();
        // The embedded QR's failures are its own to handle (it renews itself).
        if (signIn.phase !== 'error' || signIn.inline) return;
        if (toastedFailureAttempt.get(controller) === signIn.attempt) return;
        toastedFailureAttempt.set(controller, signIn.attempt);
        const message = signInFailureMessage(signIn.failure, t);
        if (message) toast.error(message);
      };
      maybeToastSignInError();
      return controller.subscribe(() => {
        maybeToastSignInError();
        listener();
      });
    },
    [controller, t],
  );
  const getSnapshot = useCallback(
    () => (controller ? controller.getSnapshot() : EMPTY_ACCOUNT_DIALOG_SNAPSHOT),
    [controller],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const { view } = snapshot;
  /**
   * Hand a URL to the OS. `Linking.openURL` REJECTS when nothing can open it
   * (no browser, an unregistered scheme, a blocked navigation) — a press that
   * then does nothing at all is exactly the dead end this reports instead.
   */
  const openExternal = useCallback(
    (url: string) => {
      // Wrapped so a synchronous throw lands in the same handler as a rejection.
      Promise.resolve()
        .then(() => Linking.openURL(url))
        .catch(() => {
          toast.error(t('accountSwitcher.linkOpenFailed'));
        });
    },
    [t],
  );

  // Everything that is NOT the surface's one primary action. Wired once here;
  // each view picks the subset that is a genuine alternative to ITS primary
  // surface and hides them behind "Having trouble?" (issue #691).
  const alternatives = useMemo<SignInAlternatives>(
    () => ({
      onShowQr: () => void controller?.showQr(),
      onGetCommons: () => openExternal(getCommonsAcquisitionUrl()),
      // Made right here, on every platform: a username, an email and its code.
      onCreateAccount: () => controller?.startSignup(),
    }),
    [controller, openExternal],
  );

  if (!controller) {
    return null;
  }

  if (view === 'qr') {
    return (
      <SignInRequestView
        snapshot={snapshot}
        t={t}
        onRetry={() => void controller.retrySignIn()}
        alternatives={alternatives}
      />
    );
  }

  if (view === 'signup') {
    return (
      <OxySignUpPanel
        host="dialog"
        onSignedIn={() => onComplete?.()}
        onSignIn={() => controller.setView('signin')}
      />
    );
  }

  return (
    <OxySignInPanel
      host="dialog"
      onSignedIn={() => onComplete?.()}
      onCreateAccount={alternatives.onCreateAccount}
    />
  );
};

export default OxyAuthChooser;
