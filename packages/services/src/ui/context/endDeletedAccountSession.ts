import type { AuthStateStore, PersistedAuthState, SessionClient } from '@oxy.so/core/session';
import type { OxyServices } from '@oxy.so/core';
import type { OxyRuntime } from '../runtime';

export interface EndDeletedAccountSessionDeps {
  oxyServices: OxyServices;
  store: AuthStateStore;
  runtime: OxyRuntime;
  sessionClient: SessionClient;
  syncFromClient: () => Promise<void>;
  clearSessionState: () => Promise<void>;
  /** The app's session is its own key's (`sessionMode: 'identity'`): it never moves to another account. */
  identityBound: boolean;
  logger?: (message: string, error?: unknown) => void;
}

/**
 * End what this app still holds of an account the server has just deleted.
 *
 * The server signs the account out of every device and only then answers, so
 * the device's new state usually arrives first, as a push. A push keeps the
 * stored credential on purpose (an empty one may be a reconnect artifact), and
 * by now this app may already have moved on to another account of the device.
 * So neither "the push did it" nor a plain `logout()` is right: the first left
 * the deleted account's session in storage, the second signs out whoever is
 * active now. This reads which of the two orders happened and finishes either:
 *
 *  - nobody is left on the device → the stored credential goes, and the local
 *    session if the push has not taken it yet;
 *  - somebody is → the credential is the DEVICE's and stays; this app moves to
 *    the account the server made active.
 *
 * Never rejects: the account is gone whatever happens here.
 *
 * @param before The stored credential when the deletion was sent, which tells
 *   the deleted account's apart from one a sign-in has saved since.
 */
export async function endDeletedAccountSession(
  accountId: string,
  before: PersistedAuthState | null,
  {
    oxyServices,
    store,
    runtime,
    sessionClient,
    syncFromClient,
    clearSessionState,
    identityBound,
    logger,
  }: EndDeletedAccountSessionDeps,
): Promise<void> {
  const attempt = async <T>(what: string, work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work();
    } catch (error) {
      logger?.(`Failed to ${what} after an account deletion`, error);
      return null;
    }
  };
  /** Who is left on the device; the accounts the deleted one operated went with it. */
  const remaining = () =>
    (sessionClient.getState()?.accounts ?? []).filter(
      (account) => account.accountId !== accountId && account.operatedByUserId !== accountId,
    );
  const bearerOf = () => oxyServices.session.userId;

  // The device's state here may predate the deletion. Its bearer is dead, so ask
  // with the device credential: a token back is for whoever is active now.
  const state = sessionClient.getState();
  const stale = state === null || state.accounts.some((a) => a.accountId === accountId);
  if (!identityBound && (stale || (remaining().length > 0 && bearerOf() === accountId))) {
    const token = await attempt('move to the remaining account', () =>
      oxyServices.http.refreshAccessToken('preflight'),
    );
    if (token && bearerOf() !== accountId) {
      await attempt('read the device state', () => sessionClient.bootstrap());
    }
  }

  const bearer = bearerOf();
  const movedOn = bearer !== null && bearer !== accountId;
  if (movedOn || remaining().length > 0) {
    await attempt('show the remaining account', syncFromClient);
  } else {
    if (
      !identityBound &&
      (await store.setAutomaticIdentitySignInSuppressed?.(true).catch(() => false)) === false
    ) {
      logger?.('Failed to persist the sign-out of a deleted account');
    }
    const held = await attempt('read the stored session', () => store.load());
    const savedSince =
      held !== null && held.userId !== accountId && held.sessionId !== before?.sessionId;
    if (!savedSince) await attempt('clear the stored session', () => store.clear());
    if (sessionClient.getState()?.accounts.length) sessionClient.resetLocalState();
  }

  if (runtime.getSnapshot().account?.id === accountId || bearerOf() === accountId) {
    await attempt('clear the local session', clearSessionState);
  }
}
