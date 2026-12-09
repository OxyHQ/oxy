import type { ComponentType } from 'react';
import type { RouteName } from './routes';
import PaymentGatewayScreenComponent from '../screens/PaymentGatewayScreen';
import OxyOneScreenComponent from '../screens/OxyOneScreen';
import AccountDialogScreenComponent from '../components/OxyAccountDialogScreen';

export const screenComponents: Record<RouteName, ComponentType<never>> = {
  PaymentGateway: PaymentGatewayScreenComponent,
  OxyOne: OxyOneScreenComponent,
  // Informational screens
  // User list screens (followers/following)
  // The account's own sign-in security, in its settings.
  // Unified account switcher + sign-in surface. Its body lives in the
  // `OxyAccountDialogScreen` component (folded from the standalone dialog); the
  // surface stack provides the Dialog chrome around it.
  AccountDialog: AccountDialogScreenComponent,
};
