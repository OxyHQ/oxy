import type { ComponentType } from 'react';
import type { RouteName } from './routes';
import SupervisionScreenComponent from '../screens/SupervisionScreen';
import AccountVerificationScreenComponent from '../screens/AccountVerificationScreen';
import PaymentGatewayScreenComponent from '../screens/PaymentGatewayScreen';
import PrivacySettingsScreenComponent from '../screens/PrivacySettingsScreen';
import OxyOneScreenComponent from '../screens/OxyOneScreen';
import HistoryViewScreenComponent from '../screens/HistoryViewScreen';
import LearnMoreUsernamesScreenComponent from '../screens/LearnMoreUsernamesScreen';
import CreateAccountScreenComponent from '../screens/CreateAccountScreen';
import AccountMembersScreenComponent from '../screens/AccountMembersScreen';
import DomainsScreenComponent from '../screens/DomainsScreen';
import AccountDialogScreenComponent from '../components/OxyAccountDialogScreen';

export const screenComponents: Record<RouteName, ComponentType<never>> = {
  Supervision: SupervisionScreenComponent,
  AccountVerification: AccountVerificationScreenComponent,
  PaymentGateway: PaymentGatewayScreenComponent,
  PrivacySettings: PrivacySettingsScreenComponent,
  OxyOne: OxyOneScreenComponent,
  HistoryView: HistoryViewScreenComponent,
  // Informational screens
  LearnMoreUsernames: LearnMoreUsernamesScreenComponent,
  // User list screens (followers/following)
  CreateAccount: CreateAccountScreenComponent,
  AccountMembers: AccountMembersScreenComponent,
  Domains: DomainsScreenComponent,
  // The account's own sign-in security, in its settings.
  // Unified account switcher + sign-in surface. Its body lives in the
  // `OxyAccountDialogScreen` component (folded from the standalone dialog); the
  // surface stack provides the Dialog chrome around it.
  AccountDialog: AccountDialogScreenComponent,
};
