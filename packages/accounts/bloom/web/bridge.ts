/**
 * `/bridge`: how an official Oxy web app joins the browser's ONE device session (ADR 0029 D2), the page `auth.oxy.so/bridge` was
 * (`packages/auth/lib/bridge.ts`), now one of accounts.oxy.so's own pages (bloom.json `web.pages`): no app, no UI.
 *
 * Different domains share no storage, so the browser's Oxy device lives on this origin. An app holding no device credential opens
 * this page from a sign-in press (never on load); it closes in well under a second:
 *
 *  1. read `client_id`, `redirect_uri`, `state` and `code_challenge` (S256 only) from the query;
 *  2. load this origin's device credential from the SAME store the accounts app's session keeps it in (core's `WebCredentialStore`:
 *     `localStorage["oxy.auth.v1"]`, its warm token under `["oxy.auth.token.v1"]`, an earlier Bloom build's under
 *     `["bloom.secure:oxy.auth.v1:state"]`), so this page and the app's own sign-ins share one device; or register a new, empty
 *     device when there is none (or the stored one answers `invalid_device_secret`) and save it there;
 *  3. ask the API for a one-use join code bound to the app, its exact registered redirect URI and its PKCE challenge;
 *  4. post `{ type, code, state }` to `window.opener` at the redirect URI's exact origin (never `*`) and close. Any failure posts an
 *     error code instead, and closes.
 *
 * SECURITY: the code is useless without the app's PKCE verifier, is bound to one official application and one exact redirect URI
 * (the API refuses anything else when issuing it), lives about a minute and is spent on first use. Only that code, the `state` echo
 * and an error code cross the window boundary, never the device secret. No cookie is read or written (`credentials: 'omit'`).
 *
 * Every dependency is injected (the store over a `Storage`, the API over `fetch`), so this module has no side effects and is tested
 * as it is (`bridge.test.ts`); the page's entry is `bridge-page.ts`.
 */

/** The Oxy API (the accounts app's `ACCOUNTS_API_URL`). */
export const OXY_API_URL = 'https://api.oxy.so';

/** Message type carrying a join code. */
export const BRIDGE_CODE_MESSAGE_TYPE = 'oxy:bridge:code';
/** Message type carrying a failure. */
export const BRIDGE_ERROR_MESSAGE_TYPE = 'oxy:bridge:error';

export interface BridgeCodeMessage {
  type: typeof BRIDGE_CODE_MESSAGE_TYPE;
  code: string;
  state: string;
}

export interface BridgeErrorMessage {
  type: typeof BRIDGE_ERROR_MESSAGE_TYPE;
  error: string;
  state: string;
}

export type BridgeMessage = BridgeCodeMessage | BridgeErrorMessage;

/** A validated bridge request. */
export interface BridgeRequest {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  /** The redirect URI's origin: the ONLY window the result is posted to. */
  targetOrigin: string;
}

const PKCE_S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The query as a request, or `null` when anything is missing or malformed: a method other than S256, a challenge that is not one,
 * or a redirect URI without a web origin, which could never be a message target.
 */
export function parseBridgeRequest(search: string): BridgeRequest | null {
  const params = new URLSearchParams(search);
  const clientId = params.get('client_id');
  const redirectUri = params.get('redirect_uri');
  const state = params.get('state');
  const codeChallenge = params.get('code_challenge');
  const method = params.get('code_challenge_method') ?? 'S256';
  if (!clientId || !redirectUri || !state || !codeChallenge) return null;
  if (method !== 'S256' || !PKCE_S256_CHALLENGE.test(codeChallenge)) return null;
  let targetOrigin: string;
  try {
    const url = new URL(redirectUri);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    targetOrigin = url.origin;
  } catch {
    return null;
  }
  return { clientId, redirectUri, state, codeChallenge, targetOrigin };
}

/** A failed API call: its HTTP status and the API's `error` code, when any. */
export class BridgeApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(code ?? `HTTP ${status}`);
    this.name = 'BridgeApiError';
  }
}

export interface DeviceCredential {
  deviceId: string;
  deviceSecret: string;
}

/** The slice of the session's credential store the bridge uses. */
export interface BridgeCredentialStore {
  load(): Promise<{ deviceId?: string; deviceSecret?: string } | null>;
  save(state: {
    sessionId: string;
    userId: string;
    deviceId: string;
    deviceSecret: string;
  }): Promise<boolean>;
}

/** `AUTH_STATE_STORAGE_KEY`: the durable credential. */
export const OXY_AUTH_STATE_KEY = 'oxy.auth.v1';
/** `AUTH_STATE_TOKEN_STORAGE_KEY`: the best-effort warm token. */
export const OXY_AUTH_TOKEN_KEY = 'oxy.auth.token.v1';
/** Where an earlier Bloom web build kept the whole credential (Bloom's `SecureStore("oxy.auth.v1")`, key `state`). */
export const OXY_AUTH_LEGACY_KEY = 'bloom.secure:oxy.auth.v1:state';

/** A non-empty string member, or `undefined`. */
function text(o: Record<string, unknown>, key: string): string | undefined {
  const value = o[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** A JSON object, or `null`. */
function objectOf(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The accounts app's credential store over `storage`, read and written exactly as core's `WebCredentialStore` (and the React
 * `createWebAuthStateStore` before it) does: a durable blob that does not parse, or holds neither the session's identity nor the
 * device credential, is no credential; with no durable blob, an earlier Bloom build's is read. A write puts the small fields in the
 * React store's order, reads them back, drops the warm token (a device-only state has none) and the earlier build's key.
 */
export function createPageCredentialStore(storage: Storage): BridgeCredentialStore {
  return {
    async load() {
      const durable = objectOf(storage.getItem(OXY_AUTH_STATE_KEY));
      const o =
        durable ??
        (storage.getItem(OXY_AUTH_STATE_KEY) === null
          ? objectOf(storage.getItem(OXY_AUTH_LEGACY_KEY))
          : null);
      if (!o) return null;
      const deviceId = text(o, 'deviceId');
      const deviceSecret = text(o, 'deviceSecret');
      const identity = text(o, 'sessionId') !== undefined && text(o, 'userId') !== undefined;
      if (!identity && (deviceId === undefined || deviceSecret === undefined)) return null;
      return { deviceId, deviceSecret };
    },
    async save(state) {
      const fields: Record<string, string> = { sessionId: state.sessionId, userId: state.userId };
      if (state.deviceId) fields.deviceId = state.deviceId;
      if (state.deviceSecret) fields.deviceSecret = state.deviceSecret;
      const durable = JSON.stringify(fields);
      try {
        storage.setItem(OXY_AUTH_STATE_KEY, durable);
        if (storage.getItem(OXY_AUTH_STATE_KEY) !== durable) return false;
        storage.removeItem(OXY_AUTH_TOKEN_KEY);
        storage.removeItem(OXY_AUTH_LEGACY_KEY);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export interface BridgeDeps {
  store: BridgeCredentialStore;
  registerDevice(): Promise<DeviceCredential>;
  requestJoinCode(
    input: DeviceCredential & {
      clientId: string;
      redirectUri: string;
      codeChallenge: string;
      codeChallengeMethod: 'S256';
    },
  ): Promise<{ code: string }>;
}

async function registerAndSave(deps: BridgeDeps): Promise<DeviceCredential> {
  const credential = await deps.registerDevice();
  // A device-only state: nobody is signed in on it yet. The app's session restores from it like any other holder.
  await deps.store.save({ sessionId: '', userId: '', ...credential });
  return credential;
}

/**
 * This origin's device → a join code for the requesting app. A stored credential the API no longer recognises (its device ended
 * with nobody signed in) is replaced by a newly registered device, once.
 */
export async function obtainJoinCode(deps: BridgeDeps, request: BridgeRequest): Promise<string> {
  const stored = await deps.store.load();
  let credential: DeviceCredential =
    stored?.deviceId && stored.deviceSecret
      ? { deviceId: stored.deviceId, deviceSecret: stored.deviceSecret }
      : await registerAndSave(deps);
  const ask = () =>
    deps.requestJoinCode({
      ...credential,
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      codeChallengeMethod: 'S256',
    });
  try {
    return (await ask()).code;
  } catch (error) {
    if (!(error instanceof BridgeApiError) || error.code !== 'invalid_device_secret') throw error;
    credential = await registerAndSave(deps);
    return (await ask()).code;
  }
}

/** The message for the opener: a code, or an error code. Never throws. */
export async function runBridge(deps: BridgeDeps, request: BridgeRequest): Promise<BridgeMessage> {
  try {
    const code = await obtainJoinCode(deps, request);
    return { type: BRIDGE_CODE_MESSAGE_TYPE, code, state: request.state };
  } catch (error) {
    const code = error instanceof BridgeApiError && error.code ? error.code : 'bridge_failed';
    return { type: BRIDGE_ERROR_MESSAGE_TYPE, error: code, state: request.state };
  }
}

/** The opener surface a message is posted to. */
export interface BridgeOpener {
  postMessage(message: BridgeMessage, targetOrigin: string): void;
}

/** Posts to the opener at the redirect URI's exact origin: false with no opener, no origin, `null`, `*`, or a throw. */
export function deliverBridgeMessage(
  opener: BridgeOpener | null | undefined,
  message: BridgeMessage,
  targetOrigin: string,
): boolean {
  if (!opener || !targetOrigin || targetOrigin === 'null' || targetOrigin === '*') return false;
  try {
    opener.postMessage(message, targetOrigin);
    return true;
  } catch {
    return false;
  }
}

/** The API half, over plain `fetch` with no credentials: every bridge route answers `{ data }` on success and `{ error }` on failure. */
export function createBridgeApi(apiBaseUrl: string, fetchImpl: typeof fetch = fetch) {
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const response = await fetchImpl(`${apiBaseUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
    });
    let json: { data?: T; error?: unknown } | null = null;
    try {
      json = (await response.json()) as { data?: T; error?: unknown };
    } catch {
      json = null;
    }
    if (!response.ok || !json?.data) {
      throw new BridgeApiError(
        response.status,
        typeof json?.error === 'string' ? json.error : null,
      );
    }
    return json.data;
  };
  return {
    registerDevice: () => post<DeviceCredential>('/session/device/register', {}),
    requestJoinCode: (input: Parameters<BridgeDeps['requestJoinCode']>[0]) =>
      post<{ code: string }>('/session/device/join-code', input),
  };
}
