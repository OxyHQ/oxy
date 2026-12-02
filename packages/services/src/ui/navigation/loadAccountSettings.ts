import type { AccountSettings } from '../components/accountSettings/AccountSettings';

/**
 * Load the `AccountSettings` body (the one `@oxy.so/services/screens` exports) on demand.
 *
 * It resolves through the screen registry's own chunk, the same `import('./screenComponents')`
 * that `loadScreens()` makes, so an app that lazy-loads it adds no new async boundary: the
 * bundler keeps one chunk for both, instead of hoisting the settings into the app's boot.
 */
export function loadAccountSettings(): Promise<typeof AccountSettings> {
  return import('./screenComponents').then((module) => module.AccountSettings);
}
