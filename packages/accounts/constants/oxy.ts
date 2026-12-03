/**
 * Oxy platform integration constants for the accounts app.
 */

import { Platform } from 'react-native';

/**
 * Public OAuth client id for this app (the registered `ApplicationCredential`
 * publicKey). Drives the #214 app-identity flow when passed to `OxyProvider`.
 * Public value — safe to commit.
 *
 * The web build (accounts.oxy.so) authenticates as its own registered
 * credential; native binaries use the one `app.config.js` also bakes into the
 * Oxy Updates manifest URL, which `__tests__/updates/app-config-client-id.test.ts`
 * keeps equal to the native value.
 */
const WEB_OXY_CLIENT_ID = 'oxy_dk_5f34d55165d830de8a06b2e41e3fb5756cb04df5667584d7';
const NATIVE_OXY_CLIENT_ID = 'oxy_dk_00f0e5d5a2e4697740a476d3cfc54f4490f01245d0d2dd05';
export const OXY_CLIENT_ID = Platform.OS === 'web' ? WEB_OXY_CLIENT_ID : NATIVE_OXY_CLIENT_ID;

/** Registered OAuth redirect surface for this web origin (exact match). */
export const OXY_AUTH_REDIRECT_URI = 'https://accounts.oxy.so';

/**
 * Deep link into the Commons app's delete-account flow. Account deletion is
 * key-gated (the API verifies a signature over `delete:<publicKey>:<ts>`), and
 * the private key lives in Commons — never in this management-only app. The
 * delete entry point in Accounts therefore hands off to Commons via its custom
 * scheme.
 */
export const COMMONS_DELETE_ACCOUNT_URL = 'commons://delete-account';
