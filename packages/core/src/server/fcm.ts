/**
 * Firebase Cloud Messaging for Oxy backends: the ONE sender every service that pushes to a Bloom
 * app's Android devices uses (Bloom's `Notifications.pushToken()` hands out a raw FCM
 * registration token there, never an Expo one).
 *
 * It speaks FCM's HTTP v1 API directly with the service account's own OAuth grant (RFC 7523, the
 * JWT bearer), as oxy's Expo sender speaks Expo's: no `firebase-admin`, no Firebase app to
 * initialize or name, nothing global. The credential is the service account of Oxy's one Firebase
 * project (`oxy-apps`), shared by every backend that pushes: `FIREBASE_SERVICE_ACCOUNT_BASE64`,
 * which ECS fills from SSM `/oxy/_shared/FIREBASE_SERVICE_ACCOUNT_BASE64`.
 *
 * A send never throws. Each token gets an outcome: `delivered`, `gone` (FCM says the token will
 * never be delivered to again, so the caller retires it) or `failed` (about this send, not the
 * device: the token stays).
 *
 * @example
 * ```ts
 * import { createFcmSender, fcmData, readFirebaseServiceAccount } from '@oxy.so/core/server';
 *
 * const account = readFirebaseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64);
 * const fcm = account ? createFcmSender({ serviceAccount: account }) : undefined;
 * const outcomes = await fcm?.send(tokens, { title, body, data: fcmData({ type, messageId }) });
 * ```
 */

import { createSign } from 'node:crypto';

/**
 * The Android notification channel a Bloom app creates (under the app's name) and shows every
 * push in. A push naming a channel the app never created still shows, in FCM's fallback channel,
 * so a sender to a Bloom app names this one.
 */
export const BLOOM_NOTIFICATION_CHANNEL = 'default';

/** The scope of the access token a send carries. */
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

/** Google's token endpoint, when the service account names none. */
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

/** How long an access token is asked for (Google's maximum). */
const ACCESS_TOKEN_SECONDS = 3600;

/** An access token is renewed this long before it expires, so none expires in flight. */
const ACCESS_TOKEN_MARGIN_MS = 60_000;

/** Sends in flight at once for one call. */
const DEFAULT_CONCURRENCY = 16;

/** How long one request to Google may take before it counts as failed. */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * FCM's `errorCode` for a token that will never be delivered to again: the app was uninstalled,
 * or the token was rotated or expired.
 *
 * Deliberately the only one. `INVALID_ARGUMENT` is answered both for a malformed token and for a
 * malformed MESSAGE, and the message is built once for every device, so reading it as "the token is
 * dead" would retire every token on a bug of ours. `SENDER_ID_MISMATCH` means the token belongs to
 * another Firebase project, a credential mistake on this side far more often than a bad token. A
 * stale token costs a request per message; a deleted live one costs a person their notifications.
 */
const GONE_ERROR_CODE = 'UNREGISTERED';

/** The fields of a Google service account key this sender reads. */
export interface FirebaseServiceAccount {
  /** The Firebase project the tokens belong to (`project_id`). */
  projectId: string;
  /** The service account (`client_email`). */
  clientEmail: string;
  /** Its RSA private key, PEM (`private_key`). Never logged. */
  privateKey: string;
  /** Where its OAuth grant is exchanged (`token_uri`). */
  tokenUri: string;
}

/**
 * The service account in a base64 JSON key (the shape of `FIREBASE_SERVICE_ACCOUNT_BASE64`), or
 * `undefined` when there is none or it is not one.
 */
export function readFirebaseServiceAccount(
  base64: string | undefined,
): FirebaseServiceAccount | undefined {
  const encoded = base64?.trim() ?? '';
  if (!encoded) return undefined;
  let key: unknown;
  try {
    key = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  } catch {
    return undefined;
  }
  if (!key || typeof key !== 'object') return undefined;
  const fields = key as Record<string, unknown>;
  const text = (name: string): string =>
    typeof fields[name] === 'string' ? (fields[name] as string) : '';
  const projectId = text('project_id');
  const clientEmail = text('client_email');
  const privateKey = text('private_key');
  if (!projectId || !clientEmail || !privateKey) return undefined;
  return { projectId, clientEmail, privateKey, tokenUri: text('token_uri') || DEFAULT_TOKEN_URI };
}

/** What a push shows and carries. */
export interface FcmNotification {
  title: string;
  body: string;
  /** What a tap hands the app (Bloom's `Notifications.onOpen`). FCM carries strings only: see {@link fcmData}. */
  data?: Record<string, string>;
  /** The Android channel; a Bloom app's, {@link BLOOM_NOTIFICATION_CHANNEL}, when not given. */
  channelId?: string;
  /** `high` wakes the device; FCM's default, `normal`, may wait for it. Default `high`. */
  priority?: 'high' | 'normal';
}

/** What became of one token's push. */
export type FcmOutcome =
  | { token: string; kind: 'delivered' }
  /** The token will never be delivered to again: the caller retires it. */
  | { token: string; kind: 'gone'; code: string }
  /** This send failed (quota, an outage, a refused message, no access token): the token stays. */
  | { token: string; kind: 'failed'; code: string };

export interface FcmSender {
  /** Pushes `notification` to each token. One outcome per token, in order. Never throws. */
  send(tokens: readonly string[], notification: FcmNotification): Promise<FcmOutcome[]>;
}

export interface FcmSenderOptions {
  serviceAccount: FirebaseServiceAccount;
  /** The HTTP client; the platform's `fetch` by default (a test hands its own). */
  fetch?: typeof fetch;
  /** The clock, in milliseconds. */
  now?: () => number;
  /** Sends in flight at once for one call. */
  concurrency?: number;
  /** How long one request to Google may take, in milliseconds (default 10 s). */
  timeoutMs?: number;
}

/** Keys FCM keeps for itself: a message carrying one is refused whole. */
const RESERVED_DATA_KEY = /^(from|notification|message_type|collapse_key)$|^(google|gcm)\./;

/**
 * A push's data as FCM carries it: strings, nothing absent written as a value, none of FCM's
 * reserved keys. A non-string value travels as its JSON.
 */
export function fcmData(fields: Record<string, unknown>): Record<string, string> {
  const data: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || RESERVED_DATA_KEY.test(key)) continue;
    data[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  return data;
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

/** FCM's `errorCode` (its `FcmError` detail), else the error's `status`, of an answer's body. */
function errorCodeOf(body: unknown, httpStatus: number): string {
  const error = (body as { error?: { status?: unknown; details?: unknown } } | null)?.error;
  const details = Array.isArray(error?.details) ? error.details : [];
  for (const detail of details) {
    const code = (detail as { errorCode?: unknown } | null)?.errorCode;
    if (typeof code === 'string' && code) return code;
  }
  return typeof error?.status === 'string' && error.status ? error.status : `HTTP_${httpStatus}`;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** A sender over FCM's HTTP v1 API for one service account. */
export function createFcmSender(options: FcmSenderOptions): FcmSender {
  const { serviceAccount } = options;
  const httpFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sendUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.projectId)}/messages:send`;

  let cached: { value: string; expiresAt: number } | undefined;
  let inFlight: Promise<string> | undefined;

  /** The service account's signed grant (RFC 7523). */
  function assertion(): string {
    const issuedAt = Math.floor(now() / 1000);
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64url(
      JSON.stringify({
        iss: serviceAccount.clientEmail,
        scope: FCM_SCOPE,
        aud: serviceAccount.tokenUri,
        iat: issuedAt,
        exp: issuedAt + ACCESS_TOKEN_SECONDS,
      }),
    );
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    return `${header}.${claims}.${base64url(signer.sign(serviceAccount.privateKey))}`;
  }

  async function fetchAccessToken(): Promise<string> {
    const response = await httpFetch(serviceAccount.tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(timeoutMs),
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: assertion(),
      }).toString(),
    });
    const body = (await readJson(response)) as { access_token?: unknown; expires_in?: unknown };
    if (!response.ok || typeof body?.access_token !== 'string' || !body.access_token) {
      throw new Error(`FCM access token refused (HTTP ${response.status})`);
    }
    const seconds = typeof body.expires_in === 'number' ? body.expires_in : ACCESS_TOKEN_SECONDS;
    cached = { value: body.access_token, expiresAt: now() + seconds * 1000 };
    return body.access_token;
  }

  /** The access token, minted once for every send in flight and renewed before it expires. */
  function accessToken(): Promise<string> {
    if (cached && cached.expiresAt - ACCESS_TOKEN_MARGIN_MS > now()) {
      return Promise.resolve(cached.value);
    }
    inFlight ??= fetchAccessToken().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }

  function message(token: string, notification: FcmNotification) {
    return {
      message: {
        token,
        notification: { title: notification.title, body: notification.body },
        ...(notification.data && Object.keys(notification.data).length > 0
          ? { data: notification.data }
          : {}),
        android: {
          priority: notification.priority === 'normal' ? 'NORMAL' : 'HIGH',
          notification: {
            channel_id: notification.channelId ?? BLOOM_NOTIFICATION_CHANNEL,
            sound: 'default',
          },
        },
        apns: { payload: { aps: { sound: 'default' } } },
      },
    };
  }

  async function sendOne(token: string, notification: FcmNotification): Promise<FcmOutcome> {
    const body = JSON.stringify(message(token, notification));
    try {
      for (let attempt = 0; ; attempt++) {
        const bearer = await accessToken();
        const response = await httpFetch(sendUrl, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body,
        });
        if (response.ok) return { token, kind: 'delivered' };
        // A token Google revoked before its time: mint a new one, once.
        if (response.status === 401 && attempt === 0) {
          cached = undefined;
          continue;
        }
        const code = errorCodeOf(await readJson(response), response.status);
        return code === GONE_ERROR_CODE
          ? { token, kind: 'gone', code }
          : { token, kind: 'failed', code };
      }
    } catch (error) {
      return {
        token,
        kind: 'failed',
        code: error instanceof Error && error.message ? error.message : 'FCM_SEND_FAILED',
      };
    }
  }

  return {
    async send(tokens, notification) {
      const outcomes: FcmOutcome[] = new Array(tokens.length);
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < tokens.length) {
          const index = next++;
          outcomes[index] = await sendOne(tokens[index], notification);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, tokens.length) }, worker));
      return outcomes;
    },
  };
}
