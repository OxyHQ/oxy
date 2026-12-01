/**
 * `createWebSession` — the Oxy session of a web page that has no React.
 *
 * It is the session `OxyProvider` runs on the web, without the provider: the
 * same per-origin device credential in `localStorage` (so a page and the React
 * app on one origin share one session), the same cold boot
 * ({@link runWebSessionColdBoot}: the registry classification before any local
 * secret is used, the device-secret mint, the 12 s deadline), the same refresh
 * single-flight and scheduler, and the same device `SessionClient` for sign-out
 * and account switches made elsewhere.
 *
 * It signs nobody in. A page with no session on this origin ends signed out;
 * signing in is the account dialog's job, which commits through the same store.
 * Nothing here reveals whether an account exists, and nothing asks anyone for a
 * permission: the session is the first-party device session.
 *
 * `socket.io-client` is not in its module graph: the device socket loads it
 * with a dynamic `import()` after a session exists, and only when `realtime`
 * is on.
 */

import type { User } from '../models/interfaces';
import { OxyServices } from '../OxyServices';
import { logger } from '../logger';
import {
  runWebSessionColdBoot,
  type SessionColdBootCommitInput,
  type SessionLane,
} from '../boot/webSessionColdBoot';
import { createWebAuthStateStore, type AuthStateStore } from './authStateStore';
import { createAuthRefreshHandler, startTokenRefreshScheduler } from './refresh';
import { SessionClient, type SessionStateOrigin } from './SessionClient';
import { createSessionClientHost } from './sessionClientHost';
import { createTokenTransport } from './tokenTransport';
import { saveWebSessionAccountSummary } from './webSessionPeek';

/** Where the session is: still restoring on launch, signed in, or signed out. */
export type WebSessionStatus = 'restoring' | 'signedIn' | 'signedOut';

/** What a page renders from. A new object on every change. */
export interface WebSessionSnapshot {
  readonly status: WebSessionStatus;
  /**
   * The signed-in account's profile. `null` when signed out or restoring, and,
   * rarely, while signed in but its profile could not be read yet.
   */
  readonly account: User | null;
}

export interface WebSessionOptions {
  /** The Oxy API, e.g. `https://api.oxy.so`. */
  baseURL: string;
  /**
   * The app's registered client id (the one its `OxyProvider` uses). The
   * registry decides from it whether this app may use the device session at
   * all; without an answer, no stored credential is used.
   */
  clientId: string;
  /**
   * Keep the device's state in sync over the device socket (an account
   * switched or signed out in another tab or app). It loads `socket.io-client`
   * lazily once a session exists. Default `true`.
   */
  realtime?: boolean;
  /** An `OxyServices` to use instead of a new one for `baseURL`. */
  oxyServices?: OxyServices;
  /** The credential store. Default: this origin's `localStorage`, as `OxyProvider` uses. */
  authStore?: AuthStateStore;
}

export interface WebSession {
  /** The API client the session signs: its requests carry the session's bearer. */
  readonly oxy: OxyServices;
  /**
   * Resolves once the launch restore has finished, whatever its outcome, with
   * the snapshot then. Never rejects.
   */
  restored(): Promise<WebSessionSnapshot>;
  getSnapshot(): WebSessionSnapshot;
  /** The current access token, or `null` when signed out. */
  getAccessToken(): string | null;
  /** Called on every snapshot change; returns the unsubscribe. */
  subscribe(listener: (snapshot: WebSessionSnapshot) => void): () => void;
  /**
   * Mint a fresh access token now, through the one refresh single-flight every
   * request shares. Resolves `null` when there is no session to refresh.
   */
  refresh(): Promise<string | null>;
  /**
   * Sign the current account out of this device. When it was the last one,
   * the stored credential is cleared too, so a reload restores nothing.
   */
  signOut(): Promise<void>;
  /** Stop the scheduler and the device socket. The stored session is kept. */
  dispose(): void;
}

/** Create the session and start restoring it. See {@link WebSession}. */
export function createWebSession(options: WebSessionOptions): WebSession {
  const oxy = options.oxyServices ?? new OxyServices({ baseURL: options.baseURL });
  const store = options.authStore ?? createWebAuthStateStore();
  const realtime = options.realtime !== false;

  let disposed = false;
  let lane: SessionLane | null = null;
  let snapshot: WebSessionSnapshot = { status: 'restoring', account: null };
  const listeners = new Set<(snapshot: WebSessionSnapshot) => void>();

  const publish = (next: WebSessionSnapshot): void => {
    if (disposed) return;
    if (next.status === snapshot.status && next.account === snapshot.account) return;
    snapshot = next;
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        logger.warn('A web session listener threw', { component: 'WebSession' }, error);
      }
    }
  };

  const deviceSessionAllowed = (): boolean => !disposed && lane === 'device';

  const host = createSessionClientHost(oxy);
  const client = new SessionClient(host, {
    transport: createTokenTransport(oxy),
    // The device holds no account any more. Only a REST verdict (`request`)
    // clears the stored credential; a pushed empty state may be a reconnect
    // artifact, so it ends only this page's session.
    onUnauthenticated: (origin: SessionStateOrigin) => {
      if (origin === 'request') void clearStore();
      endLocally();
    },
  });

  const refreshHandler = createAuthRefreshHandler({
    oxy,
    store,
    isCurrent: deviceSessionAllowed,
  });
  oxy.http.setAuthRefreshHandler((reason) =>
    deviceSessionAllowed() ? refreshHandler(reason) : Promise.resolve(null),
  );
  const scheduler = startTokenRefreshScheduler(oxy);

  async function clearStore(): Promise<void> {
    try {
      await store.clear();
    } catch (error) {
      logger.warn('Could not clear the stored session', { component: 'WebSession' }, error);
    }
  }

  function endLocally(): void {
    saveWebSessionAccountSummary(null);
    host.setCurrentAccountId(null);
    oxy.session.clear();
    publish({ status: 'signedOut', account: null });
  }

  async function syncDeviceCredentialToHost(): Promise<void> {
    const persisted = await store.load();
    host.setDeviceCredential(
      persisted?.deviceId && persisted.deviceSecret
        ? { deviceId: persisted.deviceId, deviceSecret: persisted.deviceSecret }
        : null,
    );
  }

  /** Load the active account's profile and publish it. */
  async function project(): Promise<void> {
    if (!oxy.session.accessToken) {
      endLocally();
      return;
    }
    const account = await oxy.users.me({ cache: false });
    host.setCurrentAccountId(account.id);
    // What the next page on this origin draws before its own restore answers.
    saveWebSessionAccountSummary(account);
    publish({ status: 'signedIn', account });
  }

  async function commitSession(input: SessionColdBootCommitInput): Promise<void> {
    if (input.accessToken) oxy.session.setAccessToken(input.accessToken);
    if (input.deviceState) client.adoptState(input.deviceState);
    try {
      await project();
    } catch (error) {
      logger.warn('Could not load the account profile', { component: 'WebSession' }, error);
    }
    if (realtime && !disposed) {
      void client.start().catch((error: unknown) => {
        logger.debug('Device socket start failed (non-fatal)', { component: 'WebSession' }, error);
      });
    }
  }

  // An account switched or signed out elsewhere: the device state moved, so
  // the page follows its active account.
  const unsubscribeState = client.subscribe((state) => {
    // While restoring, the boot's commit reads the profile itself.
    if (!state || state.accounts.length === 0 || snapshot.status === 'restoring') return;
    if (state.activeAccountId && state.activeAccountId !== snapshot.account?.id) {
      void project().catch((error: unknown) => {
        logger.warn('Could not follow the active account', { component: 'WebSession' }, error);
      });
    }
  });

  // The bearer was cleared under the page (an unrecoverable 401, a refresh that
  // found no session): it is signed out from here on.
  const unsubscribeToken = oxy.session.onChange((token) => {
    if (!token && snapshot.status === 'signedIn') {
      saveWebSessionAccountSummary(null);
      host.setCurrentAccountId(null);
      publish({ status: 'signedOut', account: null });
    }
  });

  let authResolved = false;
  const restore = runWebSessionColdBoot({
    oxyServices: oxy,
    authStore: store,
    clientId: options.clientId,
    onClassified: (classified) => {
      lane = classified;
    },
    // Signed out but holding a device credential, the boot starts the device
    // socket so this page hears a sign-in made elsewhere — only with `realtime`.
    sessionClient: { start: () => (realtime ? client.start() : Promise.resolve()) },
    syncDeviceCredentialToHost,
    commitSession: (input) => commitSession(input),
    markAuthResolved: () => {
      if (authResolved) return;
      authResolved = true;
      // A bearer for the device's account means signed in, even when its
      // profile could not be read yet (the next `refresh` reads it again).
      if (snapshot.status === 'restoring') {
        publish(
          deviceSessionAllowed() && oxy.session.accessToken
            ? { status: 'signedIn', account: null }
            : { status: 'signedOut', account: null },
        );
      }
    },
    setTokenReady: () => undefined,
    // A web origin is its own device: no shared slot, no OAuth return leg (the
    // OAuth lane belongs to third-party apps, which have their own client).
  });

  return {
    oxy,
    restored: () => restore.then(() => snapshot),
    getSnapshot: () => snapshot,
    getAccessToken: () => (deviceSessionAllowed() ? oxy.session.accessToken : null),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async refresh() {
      if (!deviceSessionAllowed()) return null;
      const token = await oxy.http.refreshAccessToken('preflight');
      if (token && !snapshot.account) await project();
      return token;
    },
    async signOut() {
      const accountId = snapshot.account?.id ?? oxy.session.userId;
      if (!accountId) return;
      const state = client.getState() ?? (await syncAndRead());
      if (state?.accounts.some((account) => account.accountId === accountId)) {
        await client.signOut({ accountId });
      }
      const remaining = client.getState()?.accounts ?? [];
      if (remaining.length === 0) {
        await clearStore();
        endLocally();
        return;
      }
      await project();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeState();
      unsubscribeToken();
      scheduler.dispose();
      client.stop();
      oxy.http.setAuthRefreshHandler(null);
      listeners.clear();
    },
  };

  async function syncAndRead() {
    try {
      await client.bootstrap();
    } catch (error) {
      logger.warn('Could not read the device state', { component: 'WebSession' }, error);
    }
    return client.getState();
  }
}
