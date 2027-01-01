/**
 * Where to send a user who doesn't have Commons installed yet.
 *
 * Commons has no store listing yet, so every "Get Commons" affordance points at
 * its landing page and is never a dead link. When Commons ships to TestFlight /
 * Play, put the store URLs here (a code change, not configuration).
 */
const COMMONS_LANDING_URL = 'https://oxy.so/commons';

/** The "Get Commons" href: always a working link, store listing or not. */
export function getCommonsAcquisitionUrl(): string {
  return COMMONS_LANDING_URL;
}
