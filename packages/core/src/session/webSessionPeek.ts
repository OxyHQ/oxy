/**
 * The part of the React-free web session a page needs before its first draw,
 * and the loader of the rest.
 *
 * `peekWebSession()` answers synchronously from this origin's `localStorage`,
 * with no network: is there a device credential for an account, and the
 * account's summary when this origin's web session saved one for that same
 * account. The page draws its signed-in or signed-out shell from it at once.
 *
 * `loadWebSession()` loads the session itself (`createWebSession`: the API
 * client, the cold boot, the refresh, the device socket) with `import()`, so a
 * page's first load holds only this module.
 *
 * A peek is a hint, never a verdict: the credential may have been revoked
 * since. The session's restore decides; a page shows what it says once it
 * answers.
 */

import type { WebSession, WebSessionOptions } from './webSession';

/** Where `createWebSession` keeps the signed-in account's summary for the next peek. */
export const WEB_SESSION_ACCOUNT_STORAGE_KEY = 'oxy.web-session.account.v1';

/** The device credential's key, shared with `OxyProvider` (`AUTH_STATE_STORAGE_KEY`). */
const CREDENTIAL_STORAGE_KEY = 'oxy.auth.v1';

/** What the page's account slot draws: never more than the profile shows publicly. */
export interface WebSessionAccountSummary {
  readonly id: string;
  readonly username: string;
  /** The name the account chose to show; when absent, the page shows the handle. */
  readonly displayName?: string;
  /** The avatar's file id. */
  readonly avatar?: string;
}

export interface WebSessionPeek {
  /**
   * `likelySignedIn`: this origin holds a device credential for an account.
   * `signedOut`: it holds none, so the restore cannot sign anyone in.
   */
  readonly status: 'likelySignedIn' | 'signedOut';
  /** The account the credential was minted for. */
  readonly userId?: string;
  /** Its summary, when the last web session on this origin saved one for it. */
  readonly account?: WebSessionAccountSummary;
}

function storage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function readJson(key: string): Record<string, unknown> | null {
  try {
    const raw = storage()?.getItem(key);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** Read the session this origin holds, synchronously and without the network. */
export function peekWebSession(): WebSessionPeek {
  const credential = readJson(CREDENTIAL_STORAGE_KEY);
  if (
    !credential ||
    !nonEmpty(credential.deviceId) ||
    !nonEmpty(credential.deviceSecret) ||
    !nonEmpty(credential.userId)
  ) {
    return { status: 'signedOut' };
  }
  const userId = credential.userId;
  const saved = readJson(WEB_SESSION_ACCOUNT_STORAGE_KEY);
  const account =
    saved && saved.id === userId && nonEmpty(saved.username)
      ? {
          id: userId,
          username: saved.username,
          ...(nonEmpty(saved.displayName) ? { displayName: saved.displayName } : {}),
          ...(nonEmpty(saved.avatar) ? { avatar: saved.avatar } : {}),
        }
      : undefined;
  return account
    ? { status: 'likelySignedIn', userId, account }
    : { status: 'likelySignedIn', userId };
}

/** The profile fields a summary is made from (a `User` has them). */
export interface WebSessionAccountProfile {
  readonly id: string;
  readonly username: string;
  readonly name?: { readonly displayName?: string } | null;
  readonly avatar?: string | null;
}

/**
 * Save the summary of the signed-in account that the next peek on this origin
 * reads, or drop it with `null` (signed out). `createWebSession` calls it, and so
 * does `OxyProvider` on the web, so a page without React draws the account the
 * React app last showed. Best effort, and a no-op where there is no
 * `localStorage`.
 */
export function saveWebSessionAccountSummary(account: WebSessionAccountProfile | null): void {
  try {
    const store = storage();
    if (!store) return;
    if (!account) {
      store.removeItem(WEB_SESSION_ACCOUNT_STORAGE_KEY);
      return;
    }
    const summary: WebSessionAccountSummary = {
      id: account.id,
      username: account.username,
      ...(account.name?.displayName ? { displayName: account.name.displayName } : {}),
      ...(account.avatar ? { avatar: account.avatar } : {}),
    };
    store.setItem(WEB_SESSION_ACCOUNT_STORAGE_KEY, JSON.stringify(summary));
  } catch {
    // Best effort: a missing summary only means the next page draws the account later.
  }
}

/**
 * Load the session code and create the session. The same as
 * `createWebSession(options)`, with the session's modules loaded on demand.
 */
export async function loadWebSession(options: WebSessionOptions): Promise<WebSession> {
  const { createWebSession } = await import('./webSession');
  return createWebSession(options);
}
