import { useURL } from 'expo-linking';
import { AccountInvitationAcceptance } from '@oxy.so/services';

export default function InvitationScreen() {
  const nativeUrl = useURL();
  return <AccountInvitationAcceptance token={nativeUrl?.split('#')[1] ?? ''} />;
}
