/**
 * The entry of `/bridge` (bloom.json `web.pages`, ADR 0029 D2; `bridge.ts` has the logic). No app, no UI: it runs, posts one
 * message to the window that opened it, and closes.
 */
import {
  BRIDGE_ERROR_MESSAGE_TYPE,
  type BridgeOpener,
  createBridgeApi,
  createPageCredentialStore,
  deliverBridgeMessage,
  OXY_API_URL,
  parseBridgeRequest,
  runBridge,
} from './bridge';

async function main(): Promise<void> {
  const opener = window.opener as BridgeOpener | null;
  const request = parseBridgeRequest(window.location.search);
  if (request) {
    const api = createBridgeApi(OXY_API_URL);
    const message = await runBridge(
      { store: createPageCredentialStore(window.localStorage), ...api },
      request,
    );
    deliverBridgeMessage(opener, message, request.targetOrigin);
    return;
  }
  // Without a valid request there is no origin to answer to but the redirect URI's own, when it has one; the app's window watch sees
  // this one close either way.
  const params = new URLSearchParams(window.location.search);
  const redirectUri = params.get('redirect_uri');
  const state = params.get('state') ?? '';
  try {
    const origin = redirectUri ? new URL(redirectUri).origin : null;
    if (origin) {
      deliverBridgeMessage(
        opener,
        { type: BRIDGE_ERROR_MESSAGE_TYPE, error: 'invalid_request', state },
        origin,
      );
    }
  } catch {
    // Nothing to answer to.
  }
}

void main().finally(() => {
  window.close();
});
