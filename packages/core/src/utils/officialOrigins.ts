import { isLoopbackOrigin } from '@oxy.so/contracts/client';
export { isLoopbackOrigin } from '@oxy.so/contracts/client';
/**
 * Official first-party web origin allowlist — shared by OAuth redirect
 * validation and the server-side trusted-origin checks.
 */

import { CENTRAL_IDP_APEX } from './authWebUrl';
import { registrableApex } from './registrableApex';

/**
 * Official first-party registrable apexes (mirrors API trusted origins). Every
 * subdomain of one of these counts as official, so an apex is listed only when
 * Oxy's apps own all of its names.
 *
 * mention.earth is NOT one: since 2026-12-13 its subdomains are Mention users'
 * Bluesky handles (`<username>.mention.earth`, Mention docs/bluesky-native.md),
 * and the apex only redirects to mention.org.
 */
const OFFICIAL_APEXES = new Set([
  'oxy.so',
  'fairco.in',
  'mention.org',
  'homiio.com',
  'alia.onl',
  'gemies.ai',
  'syra.fm',
  'allo.you',
  'tnp.network',
  'moovo.now',
  'mercaria.co',
]);

/**
 * Whether an origin is a loopback / local-dev origin (`localhost`, `127.0.0.1`,
 * or `[::1]` on any port, http or https).
 */
/** Whether an origin belongs to the official Oxy web ecosystem. */
export function isOfficialWebOrigin(origin: string): boolean {
  if (isLoopbackOrigin(origin)) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === CENTRAL_IDP_APEX || host.endsWith(`.${CENTRAL_IDP_APEX}`)) {
      return true;
    }
    const apex = registrableApex(host);
    return apex != null && OFFICIAL_APEXES.has(apex);
  } catch {
    return false;
  }
}

/** @deprecated Use {@link isOfficialWebOrigin}. */
export const isAllowedDeviceJoinOrigin = isOfficialWebOrigin;
