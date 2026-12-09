import type { ComponentType } from 'react';
import type { BaseScreenProps } from '../types/navigation';

export type RouteName =
  | 'Supervision'
  | 'PaymentGateway'
  | 'PrivacySettings'
  | 'OxyOne'
  | 'CreateAccount' // Create a new account (organization / project / bot)
  | 'AccountMembers' // Manage an account's members (invite / roles / transfer)
  | 'AccountDialog'; // Unified account switcher + sign-in surface (OxyAccountDialogScreen body)

type ScreenComponents = Record<RouteName, ComponentType<never>>;
let components: ScreenComponents | undefined;
let loading: Promise<void> | undefined;

export function registerScreens(screens: ScreenComponents): void {
  components = screens;
}

export function screensReady(): boolean {
  return components !== undefined;
}

/** Load the lean client's screen registry on the first surface, sharing concurrent requests. */
export function loadScreens(): Promise<void> {
  if (components) return Promise.resolve();
  loading ??= import('./screenComponents')
    .then(({ screenComponents }) => {
      registerScreens(screenComponents);
    })
    .catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
  return loading;
}

export const getScreenComponent = (route: RouteName): ComponentType<BaseScreenProps> | undefined =>
  components?.[route] as ComponentType<BaseScreenProps> | undefined;

const ROUTES: ReadonlySet<string> = new Set([
  'Supervision',
  'PaymentGateway',
  'PrivacySettings',
  'OxyOne',
  'CreateAccount',
  'AccountMembers',
  'AccountDialog',
]);
export const isValidRoute = (name: string): name is RouteName => ROUTES.has(name);
