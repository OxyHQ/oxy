/** @jest-environment node */
/**
 * The silent bridge's app half: when it may run, what it sends, and that a return is spent once, only
 * for the attempt this tab made, and never leaves a code in the address bar.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  beginSilentBridge,
  clearSilentBridgeSuppression,
  readSilentBridgeReturn,
  safeReturnTo,
  SILENT_BRIDGE_INTERVAL_MS,
  silentBridgeAllowed,
  suppressSilentBridge,
} from '../../src/ui/oauth/silentBridge';

const b64url = (bytes: Buffer) => bytes.toString('base64url');

jest.mock('@oxy.so/core', () => ({
  logger: { debug: jest.fn(), warn: jest.fn() },
  generateOAuthState: async () => b64url(randomBytes(24)),
  generatePkcePair: async () => {
    const codeVerifier = b64url(randomBytes(32));
    return {
      codeVerifier,
      codeChallenge: b64url(createHash('sha256').update(codeVerifier).digest()),
    };
  },
}));

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}

const g = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};
const KEYS = [
  'localStorage',
  'sessionStorage',
  'location',
  'history',
  'window',
  'navigator',
  'document',
];

beforeEach(() => {
  for (const key of KEYS) saved[key] = g[key];
  const win: Record<string, unknown> = {};
  win.top = win;
  g.window = win;
  g.localStorage = memoryStorage();
  g.sessionStorage = memoryStorage();
  g.navigator = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130', webdriver: false };
  g.document = { visibilityState: 'visible' };
  g.location = { pathname: '/c/1', search: '?a=1', hash: '', origin: 'https://gemies.ai' };
  g.history = { state: null, replaceState: jest.fn() };
});

afterEach(() => {
  for (const key of KEYS) g[key] = saved[key];
});

describe('when a page load may go through the silent bridge', () => {
  it('allows a real first-time tab', () => {
    expect(silentBridgeAllowed()).toBe(true);
  });

  it('never for a crawler, an automated browser, a hidden tab or a frame', () => {
    g.navigator = { userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)', webdriver: false };
    expect(silentBridgeAllowed()).toBe(false);
    g.navigator = { userAgent: 'Chrome/130', webdriver: true };
    expect(silentBridgeAllowed()).toBe(false);
    g.navigator = { userAgent: 'Chrome/130', webdriver: false };
    g.document = { visibilityState: 'hidden' };
    expect(silentBridgeAllowed()).toBe(false);
    g.document = { visibilityState: 'visible' };
    (g.window as Record<string, unknown>).top = {};
    expect(silentBridgeAllowed()).toBe(false);
  });

  it('never after an explicit sign-out here, until the person signs in on purpose', () => {
    suppressSilentBridge();
    expect(silentBridgeAllowed()).toBe(false);
    clearSilentBridgeSuppression();
    expect(silentBridgeAllowed()).toBe(true);
  });

  it('never without storage to count the attempts in', () => {
    g.localStorage = undefined;
    expect(silentBridgeAllowed()).toBe(false);
  });
});

describe('sending the visitor through the bridge', () => {
  const options = {
    bridgeOrigin: 'https://auth.oxy.so',
    clientId: 'oxy_dk_1',
    redirectUri: 'https://gemies.ai',
    returnTo: '/c/1?a=1',
  };

  it('asks for the redirect mode with a PKCE challenge and a state, and records the attempt first', async () => {
    const navigate = jest.fn();
    expect(await beginSilentBridge({ ...options, navigate, now: 1000 })).toBe(true);
    const url = new URL(navigate.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://auth.oxy.so/bridge');
    expect(url.searchParams.get('mode')).toBe('redirect');
    expect(url.searchParams.get('client_id')).toBe('oxy_dk_1');
    expect(url.searchParams.get('redirect_uri')).toBe('https://gemies.ai');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Not again in this hour, nor while this tab waits.
    expect(silentBridgeAllowed({ now: 1000 + 1000 })).toBe(false);
  });

  it('may try again once the interval has passed, in a tab that is not waiting', async () => {
    await beginSilentBridge({ ...options, navigate: jest.fn(), now: 1000 });
    (g.sessionStorage as Storage).clear();
    expect(silentBridgeAllowed({ now: 1000 + SILENT_BRIDGE_INTERVAL_MS - 1 })).toBe(false);
    expect(silentBridgeAllowed({ now: 1000 + SILENT_BRIDGE_INTERVAL_MS + 1 })).toBe(true);
  });
});

describe('the return', () => {
  async function attempt(now = Date.now()) {
    const navigate = jest.fn();
    await beginSilentBridge({
      bridgeOrigin: 'https://auth.oxy.so',
      clientId: 'oxy_dk_1',
      redirectUri: 'https://gemies.ai',
      returnTo: '/c/1?a=1',
      navigate,
      now,
    });
    return new URL(navigate.mock.calls[0][0]).searchParams.get('state') as string;
  }
  const comeBack = (code: string, state: string) => {
    (g.location as Record<string, string>).hash =
      `#oxy_bridge_code=${code}&oxy_bridge_state=${state}`;
  };

  it('gives back the code with this attempt’s verifier, once, and clears the address bar', async () => {
    const state = await attempt();
    comeBack('join-1', state);
    const returned = readSilentBridgeReturn();
    expect(returned).toMatchObject({
      code: 'join-1',
      redirectUri: 'https://gemies.ai',
      returnTo: '/c/1?a=1',
    });
    expect(returned?.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect((g.history as { replaceState: jest.Mock }).replaceState).toHaveBeenCalledWith(
      null,
      '',
      '/c/1?a=1',
    );
    // Spent: the same return is nothing the second time.
    comeBack('join-1', state);
    expect(readSilentBridgeReturn()).toBeNull();
  });

  it('refuses a code whose state is not this tab’s attempt, and one that waited too long', async () => {
    await attempt(1000);
    comeBack('join-1', 'someone-elses-state');
    expect(readSilentBridgeReturn(2000)).toBeNull();
    const late = await attempt(1000);
    comeBack('join-1', late);
    expect(readSilentBridgeReturn(1000 + 3 * 60 * 1000)).toBeNull();
  });

  it('is nothing at all without the fragment', () => {
    expect(readSilentBridgeReturn()).toBeNull();
  });
});

describe('where a visitor is put back', () => {
  it('only to a path on this origin', () => {
    expect(safeReturnTo('/c/1?a=1')).toBe('/c/1?a=1');
    expect(safeReturnTo('//evil.example/x')).toBe('/');
    expect(safeReturnTo('https://evil.example')).toBe('/');
    expect(safeReturnTo('/\\evil.example')).toBe('/');
    expect(safeReturnTo(undefined)).toBe('/');
  });
});
