/**
 * Entry of `auth.oxy.so/bridge` (see `lib/bridge.ts`). No React, no UI: it runs,
 * posts one message to the app that opened it, and closes.
 */
import { createWebAuthStateStore } from '@oxy.so/core/session';
import {
  BRIDGE_ERROR_MESSAGE_TYPE,
  createBridgeApi,
  deliverBridgeMessage,
  isSilentBridgeRequest,
  parseBridgeRequest,
  runBridge,
  runSilentBridge,
  silentBridgeReturnUrl,
  type BridgeOpener,
} from '@/lib/bridge';
import { getApiBaseUrl } from '@/lib/oxy-api-client';

/**
 * The silent bridge: an app's own page load asked (`mode=redirect`) whether this browser already
 * holds an Oxy session. A granted code goes back to the app in a fragment; anything else goes
 * BACK, and never to a URI taken from the query.
 */
async function silent(): Promise<void> {
  const request = parseBridgeRequest(window.location.search);
  if (request) {
    const api = createBridgeApi(getApiBaseUrl());
    const outcome = await runSilentBridge({ store: createWebAuthStateStore(), ...api }, request);
    if (outcome.kind === 'code') {
      window.location.replace(silentBridgeReturnUrl(request, outcome.code));
      return;
    }
  }
  if (window.history.length > 1) window.history.back();
}

async function main(): Promise<void> {
  const opener = window.opener as BridgeOpener | null;
  const request = parseBridgeRequest(window.location.search);
  if (request) {
    const api = createBridgeApi(getApiBaseUrl());
    const message = await runBridge({ store: createWebAuthStateStore(), ...api }, request);
    deliverBridgeMessage(opener, message, request.targetOrigin);
  } else {
    // Without a valid redirect URI there is no origin to answer to; the app's
    // window watch sees this one close.
    const redirectUri = new URLSearchParams(window.location.search).get('redirect_uri');
    const state = new URLSearchParams(window.location.search).get('state') ?? '';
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
}

if (isSilentBridgeRequest(window.location.search)) {
  void silent();
} else {
  void main().finally(() => {
    window.close();
  });
}
