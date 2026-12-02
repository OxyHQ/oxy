/**
 * `peekWebSession` and `loadWebSession`: what a page without React reads before
 * its first draw, and the loader that keeps the session's code out of that
 * first load.
 */

import { join, relative, resolve } from 'node:path';
import { walkImportGraph } from '../../__tests__/fixtures/importGraph';
import { AUTH_STATE_STORAGE_KEY } from '../authStateStore';
import {
  WEB_SESSION_ACCOUNT_STORAGE_KEY,
  peekWebSession,
  saveWebSessionAccountSummary,
} from '../webSessionPeek';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

const credential = {
  sessionId: 'sess-1',
  userId: 'user-1',
  deviceId: 'dev-1',
  deviceSecret: 'ds-1',
};

let storage: Storage;
beforeEach(() => {
  storage = memoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: storage,
  });
});
afterEach(() => {
  delete (globalThis as { localStorage?: Storage }).localStorage;
});

describe('peekWebSession', () => {
  it('reads the credential OxyProvider writes', () => {
    // The peek reads the key by its literal so it stays out of the store's graph.
    expect(AUTH_STATE_STORAGE_KEY).toBe('oxy.auth.v1');
  });

  it('is signed out with no credential, or one for no account', () => {
    expect(peekWebSession()).toEqual({ status: 'signedOut' });
    storage.setItem(
      AUTH_STATE_STORAGE_KEY,
      JSON.stringify({ deviceId: 'dev-1', deviceSecret: 'ds-1' }),
    );
    expect(peekWebSession()).toEqual({ status: 'signedOut' });
    storage.setItem(AUTH_STATE_STORAGE_KEY, '{not json');
    expect(peekWebSession()).toEqual({ status: 'signedOut' });
  });

  it('is likely signed in with a credential for an account', () => {
    storage.setItem(AUTH_STATE_STORAGE_KEY, JSON.stringify(credential));
    expect(peekWebSession()).toEqual({ status: 'likelySignedIn', userId: 'user-1' });
  });

  it('carries the saved summary only when it is the credential’s account', () => {
    storage.setItem(AUTH_STATE_STORAGE_KEY, JSON.stringify(credential));
    saveWebSessionAccountSummary({
      id: 'user-1',
      username: 'ada',
      name: { displayName: 'Ada' },
      avatar: 'f1',
    });
    expect(peekWebSession()).toEqual({
      status: 'likelySignedIn',
      userId: 'user-1',
      account: { id: 'user-1', username: 'ada', displayName: 'Ada', avatar: 'f1' },
    });

    // Another account signed in on this origin since: the summary is not its.
    storage.setItem(AUTH_STATE_STORAGE_KEY, JSON.stringify({ ...credential, userId: 'user-2' }));
    expect(peekWebSession()).toEqual({ status: 'likelySignedIn', userId: 'user-2' });

    saveWebSessionAccountSummary(null);
    expect(storage.getItem(WEB_SESSION_ACCOUNT_STORAGE_KEY)).toBeNull();
  });

  it('is signed out when storage cannot be read', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    expect(peekWebSession()).toEqual({ status: 'signedOut' });
  });
});

describe('the peek’s first load', () => {
  const SRC = resolve(__dirname, '../..');
  const reached = [...walkImportGraph(join(SRC, 'session/webSessionPeek.ts')).files].map((file) =>
    relative(SRC, file),
  );

  it.each([
    'session/webSession.ts',
    'session/authStateStore.ts',
    'session/SessionClient.ts',
    'HttpService.ts',
    'OxyServices.ts',
  ])('does not statically reach %s', (file) => {
    expect(reached).not.toContain(file);
  });
});
