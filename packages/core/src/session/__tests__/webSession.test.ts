/**
 * `createWebSession` — the session of a web page without React, over a real
 * `OxyServices` whose network calls are stubbed: the registry lookup, the
 * device-secret mint and the profile read.
 */

import type { DeviceTokenMintResponse } from '@oxy.so/contracts';
import { OxyServices } from '../../OxyServices';
import type { User } from '../../models/interfaces';
import { createMemoryAuthStateStore, type AuthStateStore } from '../authStateStore';
import { SessionClient } from '../SessionClient';
import { createWebSession, type WebSession, type WebSessionSnapshot } from '../webSession';
import { WEB_SESSION_ACCOUNT_STORAGE_KEY } from '../webSessionPeek';

const FIRST_PARTY = {
  id: 'mention',
  name: 'Mention',
  type: 'first_party',
  isOfficial: true,
  isInternal: false,
  scopes: [],
};

/** A bearer shaped like the server's: a JWT naming its account and expiry. */
function bearer(userId: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ userId, id: userId, exp })}.signature`;
}

const ACCESS = bearer('user-1');

const MINT: DeviceTokenMintResponse = {
  accessToken: ACCESS,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  nextDeviceSecret: 'ds-next',
  state: {
    deviceId: 'dev-1',
    accounts: [{ accountId: 'user-1', sessionId: 'sess-1', authuser: 0 }],
    activeAccountId: 'user-1',
    revision: 2,
    updatedAt: 1_700_000_000_000,
  },
};

const ACCOUNT = {
  id: 'user-1',
  username: 'ada',
  name: { displayName: 'Ada' },
  avatar: 'file-1',
} as User;

async function storeWithCredential(): Promise<AuthStateStore> {
  const store = createMemoryAuthStateStore();
  await store.save({
    sessionId: 'sess-1',
    userId: 'user-1',
    deviceId: 'dev-1',
    deviceSecret: 'ds-1',
  });
  return store;
}

function stubbedOxy(registry: () => Promise<unknown> = async () => FIRST_PARTY) {
  const oxy = new OxyServices({ baseURL: 'https://api.oxy.so' });
  const getPublic = jest.spyOn(oxy.apps, 'getPublic').mockImplementation(registry as never);
  const mintToken = jest.spyOn(oxy.devices, 'mintToken').mockResolvedValue(MINT as never);
  const me = jest.spyOn(oxy.users, 'me').mockResolvedValue(ACCOUNT);
  return { oxy, getPublic, mintToken, me };
}

const sessions: WebSession[] = [];
function start(options: Parameters<typeof createWebSession>[0]): WebSession {
  const session = createWebSession({ realtime: false, ...options });
  sessions.push(session);
  return session;
}

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  jest.restoreAllMocks();
});

describe('createWebSession', () => {
  it('restores the session from this origin’s device credential', async () => {
    const { oxy, mintToken, me } = stubbedOxy();
    const authStore = await storeWithCredential();
    const seen: WebSessionSnapshot[] = [];
    const session = start({
      baseURL: oxy.baseURL,
      clientId: 'mention',
      oxyServices: oxy,
      authStore,
    });
    session.subscribe((snapshot) => seen.push(snapshot));
    expect(session.getSnapshot().status).toBe('restoring');

    await session.restored();

    expect(mintToken).toHaveBeenCalledTimes(1);
    expect(me).toHaveBeenCalled();
    expect(session.getSnapshot()).toEqual({ status: 'signedIn', account: ACCOUNT });
    expect(session.getAccessToken()).toBe(ACCESS);
    expect(seen.map((snapshot) => snapshot.status)).toEqual(['signedIn']);
    // The rotated secret is what the store holds now, as OxyProvider would leave it.
    expect((await authStore.load())?.deviceSecret).toBe('ds-next');
  });

  it('ends signed out, with no request for a session, when the origin holds nothing', async () => {
    const { oxy, mintToken } = stubbedOxy();
    const session = start({
      baseURL: oxy.baseURL,
      clientId: 'mention',
      oxyServices: oxy,
      authStore: createMemoryAuthStateStore(),
    });
    await session.restored();
    expect(session.getSnapshot()).toEqual({ status: 'signedOut', account: null });
    expect(session.getAccessToken()).toBeNull();
    expect(mintToken).not.toHaveBeenCalled();
  });

  it('never uses the stored credential for an app the registry puts in the OAuth lane', async () => {
    const { oxy, mintToken } = stubbedOxy(async () => ({
      ...FIRST_PARTY,
      type: 'third_party',
      isOfficial: false,
    }));
    const session = start({
      baseURL: oxy.baseURL,
      clientId: 'someone-else',
      oxyServices: oxy,
      authStore: await storeWithCredential(),
    });
    await session.restored();
    expect(mintToken).not.toHaveBeenCalled();
    expect(session.getSnapshot().status).toBe('signedOut');
    expect(await session.refresh()).toBeNull();
  });

  it('fails closed when the registry cannot be asked', async () => {
    const { oxy, mintToken } = stubbedOxy(async () => {
      throw new Error('offline');
    });
    const session = start({
      baseURL: oxy.baseURL,
      clientId: 'mention',
      oxyServices: oxy,
      authStore: await storeWithCredential(),
    });
    await session.restored();
    expect(mintToken).not.toHaveBeenCalled();
    expect(session.getSnapshot().status).toBe('signedOut');
  });

  it('signing the last account out clears the stored credential', async () => {
    const { oxy } = stubbedOxy();
    const authStore = await storeWithCredential();
    const session = start({
      baseURL: oxy.baseURL,
      clientId: 'mention',
      oxyServices: oxy,
      authStore,
    });
    await session.restored();
    expect(session.getSnapshot().status).toBe('signedIn');

    let accounts = MINT.state.accounts;
    jest.spyOn(SessionClient.prototype, 'getState').mockImplementation(() => ({
      ...MINT.state,
      accounts,
    }));
    const signOut = jest.spyOn(SessionClient.prototype, 'signOut').mockImplementation(async () => {
      accounts = [];
    });

    await session.signOut();

    expect(signOut).toHaveBeenCalledWith({ accountId: 'user-1' });
    expect(session.getSnapshot()).toEqual({ status: 'signedOut', account: null });
    expect(session.getAccessToken()).toBeNull();
    expect(await authStore.load()).toBeNull();
  });

  it('a bearer cleared under the page signs it out', async () => {
    const { oxy } = stubbedOxy();
    const session = start({
      baseURL: oxy.baseURL,
      clientId: 'mention',
      oxyServices: oxy,
      authStore: await storeWithCredential(),
    });
    await session.restored();
    oxy.session.clear();
    expect(session.getSnapshot()).toEqual({ status: 'signedOut', account: null });
  });

  it('saves the account summary the next peek reads, and drops it on sign-out', async () => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    });
    try {
      const { oxy } = stubbedOxy();
      const session = start({
        baseURL: oxy.baseURL,
        clientId: 'mention',
        oxyServices: oxy,
        authStore: await storeWithCredential(),
      });
      await session.restored();
      expect(JSON.parse(values.get(WEB_SESSION_ACCOUNT_STORAGE_KEY) ?? 'null')).toEqual({
        id: 'user-1',
        username: 'ada',
        displayName: 'Ada',
        avatar: 'file-1',
      });
      oxy.session.clear();
      expect(values.has(WEB_SESSION_ACCOUNT_STORAGE_KEY)).toBe(false);
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it('is signed in on the bearer when the profile cannot be read yet, and reads it on refresh', async () => {
    const { oxy, me } = stubbedOxy();
    me.mockRejectedValueOnce(new Error('profile unavailable'));
    const session = start({
      baseURL: oxy.baseURL,
      clientId: 'mention',
      oxyServices: oxy,
      authStore: await storeWithCredential(),
    });
    await session.restored();
    expect(session.getSnapshot()).toEqual({ status: 'signedIn', account: null });
    expect(session.getAccessToken()).toBe(ACCESS);

    jest.spyOn(oxy.http, 'refreshAccessToken').mockResolvedValue(ACCESS);
    await session.refresh();
    expect(session.getSnapshot()).toEqual({ status: 'signedIn', account: ACCOUNT });
  });
});
