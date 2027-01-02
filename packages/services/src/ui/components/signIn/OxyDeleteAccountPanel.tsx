/**
 * Deleting an account that has no key of its own, from the account's settings
 * (the account dialog's "Manage your account", or the Accounts app):
 *
 *   type the username → a code sent to the account's email, or its password
 *   when it has no email (+ the authenticator's code when it has one) →
 *   deleted, and signed out
 *
 * An account with a Commons key is deleted with that key — in Commons, or in
 * an app that holds it (`ManageAccountScreen`); this panel says so instead.
 * It must be rendered signed in as the account.
 */

import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { surfaces } from '@oxy.so/bloom/surfaces';
import { toast } from '@oxy.so/bloom/toast';
import { useOxy } from '../../context/oxyRuntimeContext';
import { useI18n } from '../../hooks/useI18n';
import { describeApiError } from '../../utils/apiErrorMessage';
import { useAccountDeletionFlow } from './accountDeletionFlow';
import { OxyAuthLoading, OxyAuthScreen, OxyAuthScreenHeader } from './OxyAuthScreen';
import { ReauthStep } from './ReauthStep';
import { AccountFlowField, AccountFlowNotice } from './accountFlowParts';
import { accountSecurityFallback, useAccountSecurityState } from './accountSecurityState';

export interface OxyDeleteAccountPanelProps {
  /** The account is gone and this origin signed out of it. */
  onDeleted?: () => void;
  /** "Cancel". */
  onCancel?: () => void;
}

export const OxyDeleteAccountPanel: React.FC<OxyDeleteAccountPanelProps> = ({
  onDeleted,
  onCancel,
}) => {
  const { t } = useI18n();
  const { user, deleteAccount } = useOxy();
  const security = useAccountSecurityState();
  const [confirmText, setConfirmText] = useState('');
  const [deletion, setDeletion] = useAccountDeletionFlow();
  // Whether the confirmation step that sent the deletion is still on screen.
  // The server signs the account out before it answers, which takes that step
  // away, and in some apps this whole screen with it.
  const [startedHere, setStartedHere] = useState(false);
  const stepShown = startedHere && deletion !== null && user?.id === deletion.accountId;
  const stepShownRef = useRef(false);
  useEffect(() => {
    stepShownRef.current = stepShown;
    return () => {
      stepShownRef.current = false;
    };
  }, [stepShown]);

  if (deletion?.phase === 'deleted') {
    return (
      <OxyAuthScreen>
        <OxyAuthScreenHeader
          title={t('deleteAccount.keyless.done')}
          description={t('deleteAccount.keyless.doneDescription')}
        />
      </OxyAuthScreen>
    );
  }

  // Signed out of it already; the server's answer is on its way.
  if (deletion && !stepShown) return <OxyAuthLoading />;

  if (security.keyed) {
    return (
      <OxyAuthScreen>
        <OxyAuthScreenHeader title={t('deleteAccount.handoff.commonsTitle')} />
        <AccountFlowNotice testID="delete-account-keyed">
          {t('deleteAccount.keyless.keyed')}
        </AccountFlowNotice>
      </OxyAuthScreen>
    );
  }

  const fallback = accountSecurityFallback(security, t('deleteAccount.title'), t);
  if (fallback || !security.methods.value) return fallback;
  const { hasEmail, totpEnabled } = security.methods.value;

  const username = user?.username ?? '';

  return (
    <ReauthStep
      title={t('deleteAccount.title')}
      description={t('deleteAccount.keyless.subtitle', { username })}
      action="delete_account"
      // The mailbox proves it when there is one; the password only without.
      allowPassword={!hasEmail}
      allowEmail={hasEmail}
      totpEnabled={totpEnabled}
      submitLabel={t('deleteAccount.keyless.action')}
      destructive
      validate={() => {
        const typed = confirmText.trim();
        if (typed === username) return null;
        return typed
          ? t('deleteAccount.confirmMismatch', { username })
          : t('deleteAccount.confirmLabel', { username });
      }}
      onSubmit={async (proof) => {
        // The last word before it is gone: the proof is ready, and nothing has
        // been sent yet. Cancelling keeps the screen as it is, code and all.
        const confirmed = await surfaces.confirm({
          title: t('deleteAccount.title'),
          description: t('deleteAccount.warning'),
          confirmLabel: t('deleteAccount.confirm'),
          cancelLabel: t('common.cancel'),
          destructive: true,
        });
        if (!confirmed || !user) return;
        setStartedHere(true);
        setDeletion({ accountId: user.id, phase: 'deleting' });
        try {
          // Said as soon as it is true, before the sign-out is finished here.
          await deleteAccount(confirmText.trim(), { reauth: proof }, () =>
            setDeletion({ accountId: user.id, phase: 'deleted' }),
          );
        } catch (reason) {
          const reportedInPlace = stepShownRef.current;
          setDeletion(null);
          // The step says what went wrong; gone, it cannot.
          if (reportedInPlace) throw reason;
          toast.error(describeApiError(reason, t));
          return;
        }
        onDeleted?.();
      }}
      secondary={onCancel ? { label: t('common.cancel'), onPress: onCancel } : undefined}
    >
      <AccountFlowNotice type="warning" testID="delete-account-warning">
        {t('deleteAccount.warning')}
      </AccountFlowNotice>
      <AccountFlowField
        label={t('deleteAccount.confirmLabel', { username })}
        value={confirmText}
        onChange={setConfirmText}
        onSubmit={() => undefined}
        error={null}
        placeholder={username}
        autoComplete="off"
        testID="delete-account-confirm"
      />
    </ReauthStep>
  );
};
