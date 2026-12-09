import type { ComponentType } from 'react';
import type { RouteName } from './routes';
import SupervisionScreenComponent from '../screens/SupervisionScreen';
import PaymentGatewayScreenComponent from '../screens/PaymentGatewayScreen';
import PrivacySettingsScreenComponent from '../screens/PrivacySettingsScreen';
import OxyOneScreenComponent from '../screens/OxyOneScreen';
import CreateAccountScreenComponent from '../screens/CreateAccountScreen';
import AccountMembersScreenComponent from '../screens/AccountMembersScreen';
import AccountDialogScreenComponent from '../components/OxyAccountDialogScreen';

export const screenComponents: Record<RouteName, ComponentType<never>> = {
  Supervision: SupervisionScreenComponent,
  PaymentGateway: PaymentGatewayScreenComponent,
  PrivacySettings: PrivacySettingsScreenComponent,
  OxyOne: OxyOneScreenComponent,
  // Informational screens
  // User list screens (followers/following)
  CreateAccount: CreateAccountScreenComponent,
  AccountMembers: AccountMembersScreenComponent,
  // The account's own sign-in security, in its settings.
  // Unified account switcher + sign-in surface. Its body lives in the
  // `OxyAccountDialogScreen` component (folded from the standalone dialog); the
  // surface stack provides the Dialog chrome around it.
  AccountDialog: AccountDialogScreenComponent,
};
