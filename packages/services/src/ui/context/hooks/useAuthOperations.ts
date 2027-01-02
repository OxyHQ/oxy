import { useCallback } from 'react';
import { suppressSilentBridge } from '../../oauth/silentBridge';
import { logoutIsolatedOAuthSession, readIsolatedOAuthSession } from '../isolatedOAuthSession';
import { isSessionChangedError } from '../../utils/sessionChangedError';
import type { ApiError, DeleteAccountProof, User } from '@oxy.so/core';
import type { AuthStateStore, IdentityBinding, SessionClient } from '@oxy.so/core/session';
import type { ClientSession, SessionLoginResponse } from '@oxy.so/core';
import type { OxyRuntime } from '../../runtime';
import type { LogoutResult } from '../oxyContextTypes';
import { endDeletedAccountSession } from '../endDeletedAccountSession';
import { DeviceManager } from '@oxy.so/core/session';
import { fetchSessionsWithFallback } from '../../utils/sessionHelpers';
import { handleAuthError, isInvalidSessionError } from '../../utils/errorHandlers';
import { loadIdentityCrypto } from '../../utils/identityCrypto';
import type { StorageInterface } from '../../utils/storageHelpers';
import type { OxyServices } from '@oxy.so/core';

export interface UseAuthOperationsOptions {
  oxyServices: OxyServices;
  ensureDeviceSessionLane: () => void | Promise<void>;
  storage: StorageInterface | null;
  /**
   * The device-first persisted auth-state store. On EXPLICIT full sign-out the
   * session blob is cleared (`store.clear()`) so a reload's cold boot finds no
   * device credential to restore; on sign-in the returned zero-cookie device
   * credential (`deviceId` + `deviceSecret`) is persisted so the next boot
   * warm-restores without a redirect.
   */
  store: AuthStateStore;
  /**
   * The one owner of the session facts. Reads (`activeSessionId`) and writes
   * (the account, the session mirror, the loading/error gates) both go through
   * it, so this hook holds no copy of anything to fall out of step.
   */
  runtime: OxyRuntime;
  clearSessionState: () => Promise<void>;
  /** Used only by `performSignIn`'s same-user duplicate-session dedup (legacy session-validate path; unrelated to the SessionClient device-account set). */
  switchSession: (sessionId: string) => Promise<User>;
  /**
   * The Phase 3-A/3-B `SessionClient` (server-authoritative device account
   * set). Device-scoped sign-out routes through `sessionClient.signOut(...)`.
   * `logoutAll` additionally uses the global bearer endpoint so sessions on
   * other devices and their refresh-token families are revoked.
   */
  sessionClient: SessionClient;
  /** Reprojects `sessionClient.getState()` onto sessions/activeSessionId/user (Task 1's callback). Awaited after a partial `signOut` so the exposed state reflects the server truth before the call resolves. */
  syncFromClient: () => Promise<void>;
  onAuthStateChange?: (user: User | null) => void;
  onError?: (error: ApiError) => void;
  logger?: (message: string, error?: unknown) => void;
  /**
   * Identity-bound session (`sessionMode: 'identity'`). When set, a successful
   * key sign-in writes the durable `{publicKey, accountId}` pin so pinned
   * re-mints and projections bind immediately instead of waiting for a second
   * `establishIdentitySession` round-trip.
   */
  identityBinding?: IdentityBinding;
  /** Refreshes the provider's memoised pinned account id after the pin lands. */
  refreshPinnedAccountId?: () => Promise<string | null>;
}

export interface UseAuthOperationsResult {
  /** Sign in with existing public key */
  signIn: (publicKey: string, deviceName?: string) => Promise<User>;
  /** Logout from current session. Never rejects — see {@link LogoutResult}. */
  logout: (targetSessionId?: string) => Promise<LogoutResult>;
  /** Delete the signed-in account and end its session here. */
  deleteAccount: (
    confirmText: string,
    proof: DeleteAccountProof,
    onGone?: () => void,
  ) => Promise<void>;
  /** Logout from all sessions */
  logoutAll: () => Promise<void>;
}

const LOGIN_ERROR_CODE = 'LOGIN_ERROR';
const LOGOUT_ERROR_CODE = 'LOGOUT_ERROR';
const LOGOUT_ALL_ERROR_CODE = 'LOGOUT_ALL_ERROR';

/**
 * Clear the persisted device credential on an explicit full sign-out.
 * Best-effort and non-blocking: sign-out must never fail because a storage
 * write threw. Exported so `OxyContext`'s zero-account branch (a REMOTE full
 * sign-out pushed over the socket) runs the EXACT same cleanup as the local
 * `logout` / `logoutAll` paths — a remote sign-out is indistinguishable from a
 * local one to the next cold boot.
 */
export function clearPersistedAuthSafe(
  store: AuthStateStore,
  logger?: (message: string, error?: unknown) => void,
): Promise<void> {
  return store.clear().catch((clearError) => {
    logger?.('Failed to clear persisted auth state on sign-out', clearError);
  });
}

/**
 * Authentication operations using public key cryptography.
 * Accepts public key as parameter - identity management is handled by the app layer.
 */
export const useAuthOperations = ({
  oxyServices,
  ensureDeviceSessionLane,
  store,
  runtime,
  clearSessionState,
  switchSession,
  sessionClient,
  syncFromClient,
  onAuthStateChange,
  onError,
  logger,
  identityBinding,
  refreshPinnedAccountId,
}: UseAuthOperationsOptions): UseAuthOperationsResult => {
  /**
   * Internal function to perform challenge-response sign in.
   */
  const performSignIn = useCallback(
    async (publicKey: string): Promise<User> => {
      await ensureDeviceSessionLane();
      const deviceFingerprintObj = DeviceManager.getDeviceFingerprint();
      const deviceFingerprint = JSON.stringify(deviceFingerprintObj);
      const deviceInfo = await DeviceManager.getDeviceInfo();
      const deviceName = deviceInfo.deviceName || DeviceManager.getDefaultDeviceName();

      const challengeResponse = await oxyServices.auth.requestChallenge(publicKey);
      const challenge = challengeResponse.challenge;

      // Note: Biometric authentication check should be handled by the app layer
      // (e.g., accounts app) before calling signIn. The biometric preference is stored
      // in local storage as 'oxy_biometric_enabled' and can be checked there.

      // Sign the challenge
      const { SignatureService } = await loadIdentityCrypto();
      const { challenge: signature, timestamp } = await SignatureService.signChallenge(challenge);

      let fullUser: User;
      let sessionResponse: SessionLoginResponse;

      // `verifyChallenge` plants the first access token internally, mirroring
      // `claimSessionByToken`, so the client is authenticated as soon as this
      // resolves.
      sessionResponse = await oxyServices.auth.verifyChallenge(
        publicKey,
        challenge,
        signature,
        timestamp,
        deviceName,
        deviceFingerprint,
      );

      // Persist the durable device credential so a reload warm-restores this
      // session without a redirect. `verifyChallenge` plants the access token
      // internally; when the response also carries the zero-cookie device
      // credential (`deviceId` + `deviceSecret`), persist the durable blob so the
      // next cold boot re-mints an access token from it. Best-effort — a failed
      // persist never fails the sign-in.
      const deviceSecret = sessionResponse.deviceSecret;
      if (sessionResponse.deviceId && deviceSecret) {
        try {
          await store.save({
            sessionId: sessionResponse.sessionId,
            userId: sessionResponse.user.id,
            deviceId: sessionResponse.deviceId,
            deviceSecret,
            ...(sessionResponse.accessToken ? { accessToken: sessionResponse.accessToken } : {}),
            ...(sessionResponse.expiresAt ? { expiresAt: sessionResponse.expiresAt } : {}),
          });
        } catch (persistError) {
          logger?.('Failed to persist auth state after sign-in', persistError);
        }
      }

      if (identityBinding) {
        try {
          await identityBinding.pinStore.save({
            publicKey: publicKey.toLowerCase(),
            accountId: sessionResponse.user.id,
          });
          await refreshPinnedAccountId?.();
        } catch (pinError) {
          if (isSessionChangedError(pinError)) throw pinError;
          logger?.('Failed to persist identity pin after sign-in', pinError);
        }
      }

      // Register this recovered account+session into the server-authoritative
      // device-session set AND make it active: `registerAndActivate()` adds via
      // `POST /session/device/add` (identity derived from the bearer
      // `verifyChallenge` already planted) then switches to it, and
      // `syncFromClient()` reprojects the resulting server state onto the
      // exposed sessions/activeSessionId/user. Best-effort: a failure here must
      // NEVER fail the sign-in itself — cold boot re-registers this account into
      // the device set on the next load regardless.
      let deviceRegistrationCommitted = false;
      try {
        await sessionClient.registerAndActivate(sessionResponse.user.id);
        await syncFromClient();
        deviceRegistrationCommitted = true;
      } catch (registrationError) {
        if (isSessionChangedError(registrationError)) throw registrationError;
        logger?.('Failed to register sign-in into device session set', registrationError);
      }

      // Hydrate the full user from the bearer (`GET /users/me`) — `verifyChallenge`
      // has already planted the access token for this session, so the bearer IS
      // the session identity. Avoids a second, session-id-keyed source of truth
      // (`GET /session/user/:sessionId`) that can disagree with the bearer.
      fullUser = await oxyServices.users.me();

      // Fetch device sessions
      let allDeviceSessions: ClientSession[] = [];
      try {
        allDeviceSessions = await fetchSessionsWithFallback(
          oxyServices,
          sessionResponse.sessionId,
          {
            fallbackDeviceId: sessionResponse.deviceId,
            fallbackUserId: fullUser.id,
            logger,
          },
        );
      } catch (error) {
        if (isSessionChangedError(error)) throw error;
        if (__DEV__ && logger) {
          logger('Failed to fetch device sessions after login', error);
        }
      }

      // Check for existing session for same user and switch to it to avoid duplicates
      const existingSession = allDeviceSessions.find(
        (session) =>
          session.userId?.toString() === fullUser.id?.toString() &&
          session.sessionId !== sessionResponse.sessionId,
      );

      if (existingSession) {
        // Switch to existing session instead of creating duplicate
        try {
          await oxyServices.session.logout(sessionResponse.sessionId, sessionResponse.sessionId);
        } catch (logoutError) {
          if (isSessionChangedError(logoutError)) throw logoutError;
          // Non-critical - continue to switch session even if logout fails
          if (__DEV__ && logger) {
            logger('Failed to logout duplicate session, continuing with switch', logoutError);
          }
        }
        await switchSession(existingSession.sessionId);
        runtime.mergeSessions(
          allDeviceSessions.filter((session) => session.sessionId !== sessionResponse.sessionId),
          { merge: false },
        );
        onAuthStateChange?.(fullUser);
        if (
          deviceRegistrationCommitted &&
          !identityBinding &&
          (await store.setAutomaticIdentitySignInSuppressed?.(false)) === false
        )
          logger?.('Failed to release explicit sign-out intent after sign-in');
        return fullUser;
      }

      // One transition: the active id, the session mirror and the account all
      // land together, so nothing is woken holding two of the three.
      runtime.batch(() => {
        runtime.setActiveSessionId(sessionResponse.sessionId);
        runtime.mergeSessions(allDeviceSessions, { merge: true });
        runtime.setAccount(fullUser);
      });
      onAuthStateChange?.(fullUser);
      if (
        deviceRegistrationCommitted &&
        !identityBinding &&
        (await store.setAutomaticIdentitySignInSuppressed?.(false)) === false
      )
        logger?.('Failed to release explicit sign-out intent after sign-in');
      return fullUser;
    },
    [
      ensureDeviceSessionLane,
      logger,
      onAuthStateChange,
      oxyServices,
      runtime,
      sessionClient,
      store,
      switchSession,
      syncFromClient,
      identityBinding,
      refreshPinnedAccountId,
    ],
  );

  /**
   * Sign in with existing public key
   */
  const signIn = useCallback(
    async (publicKey: string, _deviceName?: string): Promise<User> => {
      let superseded = false;
      runtime.batch(() => {
        runtime.setLoading(true);
        runtime.setError(null);
      });

      try {
        return await performSignIn(publicKey);
      } catch (error) {
        if (isSessionChangedError(error)) {
          superseded = true;
          throw error;
        }
        const message = handleAuthError(error, {
          defaultMessage: 'Sign in failed',
          code: LOGIN_ERROR_CODE,
          onError,
          setAuthError: (msg: string) => runtime.setError(msg),
          logger,
        });
        runtime.setError(message);
        throw error;
      } finally {
        if (!superseded) runtime.setLoading(false);
      }
    },
    [runtime, performSignIn, onError, logger],
  );

  /**
   * Logout from session
   */
  const logout = useCallback(
    async (targetSessionId?: string): Promise<LogoutResult> => {
      const activeSessionId = runtime.getSnapshot().activeSessionId;
      if (!activeSessionId) return { status: 'signed-out' };
      // An explicit sign-out here is not undone by the browser's other sessions.
      suppressSilentBridge();

      const isolated = readIsolatedOAuthSession(runtime);
      if (isolated) {
        const result = await logoutIsolatedOAuthSession({
          session: isolated,
          targetSessionId,
          revokeSelf: (sessionId) => oxyServices.session.logout(sessionId),
          clearSessionState,
        });
        if (result.status === 'failed' && !isSessionChangedError(result.error)) {
          handleAuthError(result.error, {
            defaultMessage: 'Logout failed',
            code: LOGOUT_ERROR_CODE,
            onError,
            setAuthError: (message) => runtime.setError(message),
            logger,
          });
        }
        return result;
      }

      const sessionToLogout = targetSessionId || activeSessionId;

      try {
        // Resolve the device account backing this session from the
        // server-authoritative `SessionClient` state — SERVER revocation now
        // goes through `sessionClient.signOut(...)` instead of the
        // bearer/cookie logout endpoints.
        const device = sessionClient.getState();
        const targetAccountId = device?.accounts.find(
          (account) => account.sessionId === sessionToLogout,
        )?.accountId;
        if (targetAccountId) {
          try {
            await sessionClient.signOut({ accountId: targetAccountId });
          } catch (error) {
            // The server tells the device (a push) before it answers. A push that
            // takes the last account off ends the session the request was made
            // with, so its answer is discarded as another session's: the account
            // is off THIS device all the same, and the credential must go too.
            const now = sessionClient.getState();
            const signedOut =
              isSessionChangedError(error) &&
              now?.deviceId === device?.deviceId &&
              now?.accounts.every((account) => account.accountId !== targetAccountId);
            if (!signedOut) throw error;
          }
        } else if (!device || sessionToLogout !== activeSessionId) {
          throw new Error(`No device account found for session "${sessionToLogout}"`);
        }
        // Otherwise the server has already taken the active account off this
        // device (deleting an account detaches it everywhere before it answers):
        // only the local half of the sign-out below is left.

        // The server has already decided what (if anything) remains active on
        // this device; reproject that truth onto the exposed sessions /
        // activeSessionId / user before deciding whether additional LOCAL
        // teardown is needed.
        const remainingAccounts = sessionClient.getState()?.accounts ?? [];
        await syncFromClient();

        if (sessionToLogout === activeSessionId && remainingAccounts.length === 0) {
          // Genuine FULL sign-out (no sessions remain): clear the persisted
          // device credential so a reload's cold boot finds nothing to restore,
          // then tear down local state.
          if (
            !identityBinding &&
            (await store.setAutomaticIdentitySignInSuppressed?.(true)) === false
          )
            throw new Error('Failed to persist explicit sign-out intent');
          await clearPersistedAuthSafe(store, logger);
          await clearSessionState();
        }
        return { status: 'signed-out' };
      } catch (error) {
        if (isSessionChangedError(error)) return { status: 'failed', error };
        const isInvalid = isInvalidSessionError(error);

        // Compare the RESOLVED target, not the raw optional parameter: every
        // in-app sign-out affordance calls `logout()` with no argument, which
        // would otherwise never match `activeSessionId` and would leave the UI
        // "signed in" against a bearer the 401 lane has already cleared.
        if (isInvalid && sessionToLogout === activeSessionId) {
          // The active session is invalid → full sign-out; clear persisted state.
          const intentPersisted = identityBinding
            ? true
            : await store.setAutomaticIdentitySignInSuppressed?.(true);
          await clearPersistedAuthSafe(store, logger);
          await clearSessionState();
          return intentPersisted === false
            ? { status: 'failed', error: new Error('Failed to persist explicit sign-out intent') }
            : { status: 'signed-out' };
        }

        if (sessionClient.getState()?.accounts.length === 0) {
          await clearPersistedAuthSafe(store, logger);
          await clearSessionState();
        }
        handleAuthError(error, {
          defaultMessage: 'Logout failed',
          code: LOGOUT_ERROR_CODE,
          onError,
          setAuthError: (msg: string) => runtime.setError(msg),
          logger,
          status: isInvalid ? 401 : undefined,
        });
        // Nothing was revoked and the session is still installed here. Say so,
        // rather than letting a caller close its surface as if it had worked.
        return { status: 'failed', error };
      }
    },
    [
      clearSessionState,
      oxyServices,
      store,
      logger,
      onError,
      runtime,
      sessionClient,
      syncFromClient,
      identityBinding,
    ],
  );

  /**
   * Delete the signed-in account, then end what this app holds of it.
   */
  const deleteAccount = useCallback(
    async (confirmText: string, proof: DeleteAccountProof, onGone?: () => void): Promise<void> => {
      const accountId = runtime.getSnapshot().account?.id ?? null;
      const before = await store.load().catch(() => null);
      await oxyServices.users.deleteMe(confirmText, proof);
      onGone?.();
      if (accountId === null || readIsolatedOAuthSession(runtime)) {
        await clearSessionState();
        return;
      }
      // An identity-bound app holds one account, pinned: its sign-out can only
      // ever be that account's.
      if (identityBinding && runtime.getSnapshot().activeSessionId) {
        await logout();
        return;
      }
      await endDeletedAccountSession(accountId, before, {
        oxyServices,
        store,
        runtime,
        sessionClient,
        syncFromClient,
        clearSessionState,
        identityBound: identityBinding !== undefined,
        logger,
      });
    },
    [
      clearSessionState,
      identityBinding,
      logger,
      logout,
      oxyServices,
      runtime,
      sessionClient,
      store,
      syncFromClient,
    ],
  );

  /**
   * Logout from all sessions
   */
  const logoutAll = useCallback(async (): Promise<void> => {
    suppressSilentBridge();
    if (readIsolatedOAuthSession(runtime)) {
      throw new Error('An isolated OAuth session cannot sign out other sessions');
    }
    const activeSessionId = runtime.getSnapshot().activeSessionId;
    if (!activeSessionId) {
      const error = new Error('No active session found');
      runtime.setError(error.message);
      onError?.({ message: error.message, code: LOGOUT_ALL_ERROR_CODE, status: 404 });
      throw error;
    }

    let deviceSignOutAttempted = false;
    try {
      // Revoke the user's sessions on every other device and every refresh-
      // token family first. SessionClient's `{ all: true }` operation is only
      // device-scoped and therefore cannot implement "sign out everywhere" by
      // itself. The global endpoint deliberately preserves the current
      // session long enough for the device-scoped cleanup below to authenticate.
      await oxyServices.session.logoutAll(activeSessionId);
      deviceSignOutAttempted = true;
      await sessionClient.signOut({ all: true });
      // logoutAll is ALWAYS a full sign-out: clear the persisted device
      // credential so the next cold boot finds no session to restore, then tear
      // down local state.
      if (!identityBinding && (await store.setAutomaticIdentitySignInSuppressed?.(true)) === false)
        throw new Error('Failed to persist explicit sign-out intent');
      await clearPersistedAuthSafe(store, logger);
      await clearSessionState();
    } catch (error) {
      if (isSessionChangedError(error)) throw error;
      if (isInvalidSessionError(error)) {
        // An already-invalid bearer means the sessions this call would have
        // revoked are ALREADY gone — the sign-out happened, it just happened
        // before we asked. This is the normal tail of an account deletion
        // (`DELETE /users/me` revokes every session and detaches the account
        // from every device before returning) and of any remote revocation.
        // `HttpService` has cleared the tokens and emitted
        // `onTokensChanged(null)` by now, so rejecting here would contradict
        // the SDK's own authoritative 401 lane and hand the caller a failure
        // for work that is complete. Finish the local teardown and resolve.
        const intentPersisted = identityBinding
          ? true
          : await store.setAutomaticIdentitySignInSuppressed?.(true);
        await clearPersistedAuthSafe(store, logger);
        await clearSessionState();
        if (intentPersisted === false)
          throw new Error('Failed to persist explicit sign-out intent');
        return;
      }

      if (deviceSignOutAttempted && sessionClient.getState()?.accounts.length === 0) {
        await clearPersistedAuthSafe(store, logger);
        await clearSessionState();
      }

      const message = handleAuthError(error, {
        defaultMessage: 'Logout all failed',
        code: LOGOUT_ALL_ERROR_CODE,
        onError,
        setAuthError: (msg: string) => runtime.setError(msg),
        logger,
      });
      // `HttpService` rejects with the plain `ApiError` object `handleHttpError`
      // builds, never an `Error` instance — so rethrow the message
      // `handleAuthError` already resolved instead of a generic placeholder that
      // would erase the server's reason from every caller's toast.
      throw error instanceof Error ? error : new Error(message);
    }
  }, [
    clearSessionState,
    store,
    logger,
    onError,
    oxyServices,
    runtime,
    sessionClient,
    identityBinding,
  ]);

  return {
    signIn,
    logout,
    deleteAccount,
    logoutAll,
  };
};
