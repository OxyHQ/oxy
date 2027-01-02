/**
 * The silent bridge, the app half.
 *
 * A first-time visitor to an official Oxy web app who is already signed in to Oxy in this browser
 * (on Mention, on accounts.oxy.so) should not have to press "Sign in" to see it. Different domains
 * share no storage, so the app cannot look; it sends the visitor ONCE through `auth.oxy.so/bridge`
 * (`mode=redirect`) and the page answers with the same one-use, PKCE-bound, exact-redirect-URI join
 * code the window bridge gives, in the URL fragment of a redirect back. Redeeming it makes this app a
 * holder of the browser's device, and the ordinary mint signs it in.
 *
 * What keeps it quiet, safe and reversible:
 *  - it runs only when the boot ended signed out, with no device credential, on a real browser tab
 *    (a top-level window, not a crawler or an automated one), at most once an hour per browser and
 *    once per tab session, so a visitor who is not signed in to Oxy pays one round trip, not a loop;
 *  - it never runs after an explicit sign-out here, until the person signs in again on purpose;
 *  - the bridge registers no device and answers nothing unless a session exists; the code is useless
 *    without the verifier kept in this tab's `sessionStorage`, and the fragment carries no secret.
 */
import { generateOAuthState, generatePkcePair, logger } from '@oxy.so/core';

const ATTEMPT_KEY = 'oxy.silent-bridge.attempt.v1';
const SUPPRESSED_KEY = 'oxy.silent-bridge.suppressed.v1';
const PENDING_KEY = 'oxy.silent-bridge.pending.v1';

/** One silent attempt per browser per this long, however many tabs and visits. */
export const SILENT_BRIDGE_INTERVAL_MS = 60 * 60 * 1000;
/** How long a pending attempt may wait for its return. */
const PENDING_TTL_MS = 2 * 60 * 1000;

const CODE_PARAM = 'oxy_bridge_code';
const STATE_PARAM = 'oxy_bridge_state';

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|prerender|preview/i;

interface Pending {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  /** The page the visitor asked for: the redirect URI is the app's root, so it is put back. */
  returnTo: string;
  at: number;
}

function local(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function session(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** The person signed out HERE on purpose: no silent sign-in until they sign in on purpose. */
export function suppressSilentBridge(): void {
  try {
    local()?.setItem(SUPPRESSED_KEY, '1');
  } catch {
    // Without storage the attempt limits below still hold.
  }
}

/** The person signed in on purpose: a later sign-out elsewhere is ordinary again. */
export function clearSilentBridgeSuppression(): void {
  try {
    local()?.removeItem(SUPPRESSED_KEY);
  } catch {
    // Nothing to clear.
  }
}

export interface SilentBridgeContext {
  now?: number;
  /** A real visitor's tab: top-level, visible, not automated, not a crawler. */
  realTab?: boolean;
}

/** Whether this page load may send the visitor through the silent bridge. */
export function silentBridgeAllowed(context: SilentBridgeContext = {}): boolean {
  const now = context.now ?? Date.now();
  const storage = local();
  const tab = session();
  // Without storage there is no way to limit the attempts, so there are none.
  if (!storage || !tab) return false;
  const realTab = context.realTab ?? isRealTab();
  if (!realTab) return false;
  try {
    if (storage.getItem(SUPPRESSED_KEY) !== null) return false;
    if (tab.getItem(PENDING_KEY) !== null) return false;
    const last = Number(storage.getItem(ATTEMPT_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < SILENT_BRIDGE_INTERVAL_MS) return false;
    return true;
  } catch {
    return false;
  }
}

function isRealTab(): boolean {
  const g = globalThis as {
    window?: { top?: unknown };
    navigator?: { userAgent?: string; webdriver?: boolean };
    document?: { visibilityState?: string };
  };
  if (!g.window || g.window.top !== g.window) return false;
  if (g.navigator?.webdriver === true) return false;
  if (BOT.test(g.navigator?.userAgent ?? '')) return false;
  return g.document?.visibilityState !== 'hidden';
}

export interface BeginSilentBridgeOptions {
  bridgeOrigin: string;
  clientId: string;
  /** This app's EXACT registered redirect URI. */
  redirectUri: string;
  /** The page the visitor asked for (`pathname + search`), to return to. */
  returnTo?: string;
  navigate?: (url: string) => void;
  now?: number;
}

/**
 * Send this tab through the bridge. The attempt is recorded BEFORE the navigation, so whatever
 * happens on the way (a blocked page, a crash) a reload does not try again within the interval.
 */
export async function beginSilentBridge(options: BeginSilentBridgeOptions): Promise<boolean> {
  const storage = local();
  const tab = session();
  if (!storage || !tab) return false;
  try {
    const [pkce, state] = await Promise.all([generatePkcePair(), generateOAuthState()]);
    const now = options.now ?? Date.now();
    const pending: Pending = {
      state,
      codeVerifier: pkce.codeVerifier,
      redirectUri: options.redirectUri,
      returnTo: safeReturnTo(options.returnTo),
      at: now,
    };
    storage.setItem(ATTEMPT_KEY, String(now));
    tab.setItem(PENDING_KEY, JSON.stringify(pending));
    const url = new URL('/bridge', options.bridgeOrigin);
    url.searchParams.set('client_id', options.clientId);
    url.searchParams.set('redirect_uri', options.redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', pkce.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('mode', 'redirect');
    (options.navigate ?? ((href: string) => globalThis.location.assign(href)))(url.toString());
    return true;
  } catch (error) {
    logger.debug('The silent bridge could not start', { component: 'silentBridge' }, error);
    return false;
  }
}

/** A same-origin path only: anything else comes back to the root. */
export function safeReturnTo(returnTo: string | undefined): string {
  if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) return '/';
  if (returnTo.includes('\\') || /[\u0000-\u001f]/.test(returnTo)) return '/';
  return returnTo;
}

export interface SilentBridgeReturn {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  returnTo: string;
}

/**
 * The code this tab's own attempt came back with, or `null`. The fragment is always removed from the
 * address bar; a code is accepted only with the `state` of a pending attempt of this tab that has not
 * expired, and only once.
 */
export function readSilentBridgeReturn(now = Date.now()): SilentBridgeReturn | null {
  const location = globalThis.location;
  const hash = location?.hash ?? '';
  if (!hash.includes(STATE_PARAM)) return null;
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const code = params.get(CODE_PARAM);
  const state = params.get(STATE_PARAM);
  // Whatever it was, it is not left in the address bar, the history or a later share.
  try {
    params.delete(CODE_PARAM);
    params.delete(STATE_PARAM);
    const rest = params.toString();
    globalThis.history?.replaceState?.(
      globalThis.history.state,
      '',
      `${location.pathname}${location.search}${rest ? `#${rest}` : ''}`,
    );
  } catch {
    // The address bar keeps it; the state check below still spends it once.
  }
  const tab = session();
  const raw = tab?.getItem(PENDING_KEY) ?? null;
  tab?.removeItem(PENDING_KEY);
  if (!code || !state || !raw) return null;
  try {
    const pending = JSON.parse(raw) as Partial<Pending>;
    if (
      pending.state !== state ||
      typeof pending.codeVerifier !== 'string' ||
      typeof pending.redirectUri !== 'string' ||
      typeof pending.at !== 'number' ||
      now - pending.at > PENDING_TTL_MS
    )
      return null;
    return {
      code,
      codeVerifier: pending.codeVerifier,
      redirectUri: pending.redirectUri,
      returnTo: safeReturnTo(pending.returnTo),
    };
  } catch {
    return null;
  }
}
