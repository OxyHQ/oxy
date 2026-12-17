/**
 * Push Notification Service
 *
 * Sends push notifications through the service each install's token is a token
 * OF (`push_tokens.service`): Expo tokens (the Expo apps) via the Expo Push API,
 * a simple HTTP POST; FCM registration tokens (a Bloom app on Android,
 * `Notifications.pushToken()`) via Firebase Cloud Messaging, with
 * `@oxy.so/core/server`'s one FCM sender and the shared Firebase service account
 * (`FIREBASE_SERVICE_ACCOUNT_BASE64`, SSM `/oxy/_shared/…`). Never by the
 * token's shape.
 *
 * The notification channel/category is ALWAYS caller-supplied: this service has
 * no notion of what a message is about, so it never picks a channel of its own.
 * The one exception is FCM: a Bloom app creates exactly one Android channel,
 * `default` (`BLOOM_NOTIFICATION_CHANNEL`), so a push to it is shown there.
 * Two delivery shapes sit on top of one internal dispatcher:
 *
 *  - {@link sendPushNotification} — every install registered by the user.
 *  - {@link sendPushToTokens}     — an explicitly resolved subset of installs
 *                                   (e.g. only the user's identity-approval
 *                                   apps), where the CALLER owns the targeting.
 *
 * Neither ever throws: push is an auxiliary channel and must not fail the flow
 * that triggered it. Failures are logged and reported through the returned
 * counters.
 *
 * ## Token normalization does NOT live here
 *
 * A push token is stored trimmed. Postgres has no column-level trim, so per
 * `db/schema/CONVENTIONS.md` the normalization is applied at the REGISTRATION
 * call site (`routes/notifications.routes.ts`,
 * where `registerPushTokenSchema` trims before the value is ever stored). Every
 * token this module deletes was read back out of `push_tokens` moments earlier,
 * so it is already in stored form and trimming it again here would be a
 * no-op dressed up as a guarantee.
 */

import {
  BLOOM_NOTIFICATION_CHANNEL,
  createFcmSender,
  fcmData,
  readFirebaseServiceAccount,
  type FcmSender,
} from '@oxy.so/core/server';
import { and, eq } from '@oxy.so/db/drizzle';

import { getDb } from '../config/postgres';
import { pushTokens, type PushTokenService } from '../db/schema/pushTokens';
import { logger } from '../utils/logger';
import { tracedFetch } from '../utils/tracedFetch';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound?: 'default' | null;
  badge?: number;
  channelId?: string;
}

interface ExpoPushTicket {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: Record<string, unknown>;
}

/** What a caller wants delivered, minus the targeting. */
interface PushMessageContent {
  title: string;
  body: string;
  /**
   * Android notification channel id (and, for Expo, the logical category of the
   * message). REQUIRED and never defaulted — the service has no way to know what
   * a message is about.
   *
   * NOTE: deliberately NOT an iOS `categoryId`. A category is what binds
   * interactive ACTION BUTTONS to a notification; approval-style notifications
   * must only ever open or dismiss, never approve from the notification shade.
   */
  channelId: string;
  data?: Record<string, unknown>;
}

/** Outcome of a delivery attempt. Counts only — never device or token detail. */
export interface PushDispatchResult {
  /** Installs the attempt targeted. */
  targeted: number;
  /** Installs whose message their push service accepted (an Expo `ok` ticket, an FCM message id). */
  accepted: number;
}

/** One install to deliver to: its token and the push service it is a token of. */
export interface PushInstall {
  token: string;
  service: PushTokenService;
}

/** Remove an install its push service says will never be delivered to again. */
async function pruneInstall(userId: string, token: string): Promise<void> {
  logger.info('Removing invalid push token', { userId, tokenPrefix: token.slice(0, 12) });
  await getDb()
    .delete(pushTokens)
    .where(and(eq(pushTokens.userId, userId), eq(pushTokens.token, token)));
}

/**
 * Deliver `content` to an explicit set of installs, each through its own push
 * service. Never throws.
 */
async function dispatch(
  userId: string,
  installs: PushInstall[],
  content: PushMessageContent,
): Promise<PushDispatchResult> {
  const expoTokens = installs.filter((i) => i.service === 'expo').map((i) => i.token);
  const fcmTokens = installs.filter((i) => i.service === 'fcm').map((i) => i.token);
  const [expoAccepted, fcmAccepted] = await Promise.all([
    dispatchExpo(userId, expoTokens, content),
    dispatchFcm(userId, fcmTokens, content),
  ]);
  return { targeted: installs.length, accepted: expoAccepted + fcmAccepted };
}

/** The FCM sender, built once from the shared service account; none without it (said once). */
let fcmSender: FcmSender | null | undefined;

function getFcmSender(): FcmSender | null {
  if (fcmSender !== undefined) return fcmSender;
  const serviceAccount = readFirebaseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64);
  if (!serviceAccount) {
    logger.warn(
      'FIREBASE_SERVICE_ACCOUNT_BASE64 missing or not a service account: no push reaches an FCM token',
    );
    fcmSender = null;
    return fcmSender;
  }
  fcmSender = createFcmSender({ serviceAccount, fetch: tracedFetch });
  return fcmSender;
}

/** Test-only: forget the sender, so the next delivery reads the environment again. */
export function __resetFcmSenderForTests(): void {
  fcmSender = undefined;
}

/**
 * Deliver to FCM registration tokens (a Bloom app's Android devices), in the
 * Bloom app's one channel. A token FCM says is gone is pruned. Returns how many
 * it accepted.
 */
async function dispatchFcm(
  userId: string,
  tokens: string[],
  content: PushMessageContent,
): Promise<number> {
  if (tokens.length === 0) return 0;
  const sender = getFcmSender();
  if (!sender) return 0;

  const outcomes = await sender.send(tokens, {
    title: content.title,
    body: content.body,
    data: fcmData(content.data ?? {}),
    channelId: BLOOM_NOTIFICATION_CHANNEL,
  });

  let accepted = 0;
  for (const outcome of outcomes) {
    if (outcome.kind === 'delivered') {
      accepted++;
    } else if (outcome.kind === 'gone') {
      await pruneInstall(userId, outcome.token);
    } else {
      logger.warn('FCM did not deliver a push; the token is kept', {
        userId,
        code: outcome.code,
      });
    }
  }
  return accepted;
}

/**
 * Deliver to Expo push tokens.
 *
 * Batches at the Expo-recommended 100 messages per request and prunes tokens the
 * push service reports as `DeviceNotRegistered`. Returns how many it accepted.
 */
async function dispatchExpo(
  userId: string,
  tokens: string[],
  content: PushMessageContent,
): Promise<number> {
  let accepted = 0;

  if (tokens.length === 0) {
    return 0;
  }

  const messages: ExpoPushMessage[] = tokens.map((token) => ({
    to: token,
    title: content.title,
    body: content.body,
    data: content.data,
    sound: 'default' as const,
    channelId: content.channelId,
  }));

  // Expo recommends batching up to 100 notifications per request
  const chunks = chunkArray(messages, 100);

  for (const chunk of chunks) {
    try {
      const response = await tracedFetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip, deflate',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(chunk),
      });

      if (!response.ok) {
        logger.warn('Expo push API returned non-OK status', {
          status: response.status,
          userId,
        });
        continue;
      }

      const payload = (await response.json()) as { data: ExpoPushTicket[] };

      if (payload.data) {
        for (let i = 0; i < payload.data.length; i++) {
          const ticket = payload.data[i];

          if (ticket.status === 'ok') {
            accepted++;
            continue;
          }

          // Clean up invalid tokens (DeviceNotRegistered)
          if (
            ticket.details &&
            (ticket.details as Record<string, unknown>).error === 'DeviceNotRegistered'
          ) {
            await pruneInstall(userId, chunk[i].to);
          }
        }
      }
    } catch (err) {
      logger.warn('Failed to send push notification chunk', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return accepted;
}

/**
 * Send a push notification to ALL registered installs for a user.
 * Fire-and-forget — callers should not await this in critical paths.
 */
async function sendPushNotification(params: {
  userId: string;
  title: string;
  body: string;
  channelId: string;
  data?: Record<string, unknown>;
}): Promise<PushDispatchResult> {
  const { userId, title, body, channelId, data } = params;

  try {
    const installs = await getDb()
      .select({ token: pushTokens.token, service: pushTokens.service })
      .from(pushTokens)
      .where(eq(pushTokens.userId, userId));

    return await dispatch(userId, installs, { title, body, channelId, data });
  } catch (err) {
    logger.warn('Failed to send push notification', {
      userId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { targeted: 0, accepted: 0 };
  }
}

/**
 * Send a push notification to an EXPLICIT subset of a user's installs.
 *
 * The caller owns the targeting — and therefore the authorization decision
 * behind it; this only delivers. `userId` is still required so a token the push
 * service rejects is pruned from the right owner's registry. Each install names
 * the push service its token is a token of (`push_tokens.service`).
 */
async function sendPushToTokens(params: {
  userId: string;
  installs: PushInstall[];
  title: string;
  body: string;
  channelId: string;
  data?: Record<string, unknown>;
}): Promise<PushDispatchResult> {
  const { userId, installs, title, body, channelId, data } = params;

  try {
    return await dispatch(userId, installs, { title, body, channelId, data });
  } catch (err) {
    logger.warn('Failed to send push notification', {
      userId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { targeted: installs.length, accepted: 0 };
  }
}

/**
 * Split an array into chunks of the given size.
 */
function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

export const pushService = {
  sendPushNotification,
  sendPushToTokens,
};

export default pushService;
