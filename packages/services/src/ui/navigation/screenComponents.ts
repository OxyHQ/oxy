import type { ComponentType } from 'react';
import type { RouteName } from './routes';
import SupervisionScreenComponent from '../screens/SupervisionScreen';
import FileTrashScreenComponent from '../screens/FileTrashScreen';
import AccountVerificationScreenComponent from '../screens/AccountVerificationScreen';
import PaymentGatewayScreenComponent from '../screens/PaymentGatewayScreen';
import ProfileScreenComponent from '../screens/ProfileScreen';
import PrivacySettingsScreenComponent from '../screens/PrivacySettingsScreen';
import FileManagementScreenComponent from '../screens/FileManagementScreen';
import OxyOneScreenComponent from '../screens/OxyOneScreen';
import WelcomeNewUserScreenComponent from '../screens/WelcomeNewUserScreen';
import HistoryViewScreenComponent from '../screens/HistoryViewScreen';
import EditProfileScreenComponent from '../screens/EditProfileScreen';
import EditProfileFieldScreenComponent from '../screens/EditProfileFieldScreen';
import LearnMoreUsernamesScreenComponent from '../screens/LearnMoreUsernamesScreen';
import TrustCenterScreenComponent from '../screens/trust/TrustCenterScreen';
import TrustLeaderboardScreenComponent from '../screens/trust/TrustLeaderboardScreen';
import TrustRewardsScreenComponent from '../screens/trust/TrustRewardsScreen';
import TrustRulesScreenComponent from '../screens/trust/TrustRulesScreen';
import AboutTrustScreenComponent from '../screens/trust/TrustAboutScreen';
import TrustFAQScreenComponent from '../screens/trust/TrustFAQScreen';
import FollowersListScreenComponent from '../screens/FollowersListScreen';
import FollowingListScreenComponent from '../screens/FollowingListScreen';
import CreateAccountScreenComponent from '../screens/CreateAccountScreen';
import AccountMembersScreenComponent from '../screens/AccountMembersScreen';
import AccountSettingsScreenComponent from '../screens/AccountSettingsScreen';
import ChangeAvatarScreenComponent from '../screens/ChangeAvatarScreen';
import AvatarCropScreenComponent from '../screens/AvatarCropScreen';
import DomainsScreenComponent from '../screens/DomainsScreen';
import DeleteAccountScreenComponent from '../screens/DeleteAccountScreen';
import LinkCommonsScreenComponent from '../screens/LinkCommonsScreen';
import SignInSecurityScreenComponent from '../screens/SignInSecurityScreen';
import SignInEmailScreenComponent from '../screens/SignInEmailScreen';
import SignInPasswordScreenComponent from '../screens/SignInPasswordScreen';
import SignInAuthenticatorScreenComponent from '../screens/SignInAuthenticatorScreen';
import AccountDialogScreenComponent from '../components/OxyAccountDialogScreen';

export const screenComponents: Record<RouteName, ComponentType<never>> = {
  Supervision: SupervisionScreenComponent,
  FileTrash: FileTrashScreenComponent,
  AccountVerification: AccountVerificationScreenComponent,
  PaymentGateway: PaymentGatewayScreenComponent,
  Profile: ProfileScreenComponent,
  PrivacySettings: PrivacySettingsScreenComponent,
  FileManagement: FileManagementScreenComponent,
  OxyOne: OxyOneScreenComponent,
  WelcomeNewUser: WelcomeNewUserScreenComponent,
  HistoryView: HistoryViewScreenComponent,
  EditProfile: EditProfileScreenComponent,
  EditProfileField: EditProfileFieldScreenComponent,
  // Informational screens
  LearnMoreUsernames: LearnMoreUsernamesScreenComponent,
  // Oxy Trust screens
  TrustCenter: TrustCenterScreenComponent,
  TrustLeaderboard: TrustLeaderboardScreenComponent,
  TrustRewards: TrustRewardsScreenComponent,
  TrustRules: TrustRulesScreenComponent,
  AboutTrust: AboutTrustScreenComponent,
  TrustFAQ: TrustFAQScreenComponent,
  // User list screens (followers/following)
  FollowersList: FollowersListScreenComponent,
  FollowingList: FollowingListScreenComponent,
  CreateAccount: CreateAccountScreenComponent,
  AccountMembers: AccountMembersScreenComponent,
  AccountSettings: AccountSettingsScreenComponent,
  ChangeAvatar: ChangeAvatarScreenComponent,
  AvatarCrop: AvatarCropScreenComponent,
  Domains: DomainsScreenComponent,
  // The account's own sign-in security, in its settings.
  DeleteAccount: DeleteAccountScreenComponent,
  LinkCommons: LinkCommonsScreenComponent,
  SignInSecurity: SignInSecurityScreenComponent,
  SignInEmail: SignInEmailScreenComponent,
  SignInPassword: SignInPasswordScreenComponent,
  SignInAuthenticator: SignInAuthenticatorScreenComponent,
  // Unified account switcher + sign-in surface. Its body lives in the
  // `OxyAccountDialogScreen` component (folded from the standalone dialog); the
  // surface stack provides the Dialog chrome around it.
  AccountDialog: AccountDialogScreenComponent,
};

// For `loadAccountSettings`: the settings body rides in this chunk with its screen.
export { AccountSettings } from '../components/accountSettings/AccountSettings';
