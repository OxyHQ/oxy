import type React from 'react';
import { toast } from '@oxy.so/bloom/toast';
import { OxyDeleteAccountPanel } from '../components/signIn/OxyDeleteAccountPanel';
import { useI18n } from '../hooks/useI18n';
import type { BaseScreenProps } from '../types/navigation';
import { AccountSecurityPanelFrame } from './AccountSecurityPanelScreen';

/** `DeleteAccount`: delete an account without a key, with a code by email. */
const DeleteAccountScreen: React.FC<BaseScreenProps> = ({ onClose, goBack }) => {
  const { t } = useI18n();
  return (
    <AccountSecurityPanelFrame>
      <OxyDeleteAccountPanel
        onCancel={goBack ?? onClose}
        // There is no account left to come back to: the whole surface closes.
        onDeleted={() => {
          toast.success(t('deleteAccount.keyless.done'));
          onClose?.();
        }}
      />
    </AccountSecurityPanelFrame>
  );
};

export default DeleteAccountScreen;
