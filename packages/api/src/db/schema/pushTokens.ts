/**
 * `push_tokens` — one push-notification install: the pair (user, push token).
 *
 * Ported from `models/PushToken.ts`. See that file for what `device_id` and
 * `application_id` scope, and why both are nullable. `service` says what the
 * token is a token OF, so the sender picks the push service by it, never by the
 * token's shape.
 */

import { sql } from '@oxy.so/db/drizzle';
import { check, index, pgTable, text, unique } from '@oxy.so/db/drizzle/pg-core';
import { applications } from './applications';
import { createdAt, generatedId, updatedAt } from '@oxy.so/db';
import { users } from './users';

/** The platforms a push install can be registered for. */
export const PUSH_TOKEN_PLATFORMS = ['ios', 'android', 'web'] as const;

/**
 * The push services a token can be a token of: `expo`, an Expo push token
 * (`ExponentPushToken[…]`, the Expo apps), delivered through Expo's push service;
 * `fcm`, a raw Firebase Cloud Messaging registration token (a Bloom app on
 * Android, `Notifications.pushToken()`), delivered through FCM.
 */
export const PUSH_TOKEN_SERVICES = ['expo', 'fcm'] as const;
export type PushTokenService = (typeof PUSH_TOKEN_SERVICES)[number];

export const pushTokens = pgTable(
  'push_tokens',
  {
    id: generatedId(),
    /** A deleted account must stop receiving push notifications. */
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text().notNull(),
    platform: text({ enum: PUSH_TOKEN_PLATFORMS }).notNull(),
    /** Every install registered before FCM was an Expo token, hence the default. */
    service: text({ enum: PUSH_TOKEN_SERVICES }).notNull().default('expo'),
    /** Central device id of the install (same id space as `DeviceSession.deviceId`). */
    deviceId: text(),
    /**
     * The application whose install this is. NULL means "not scoped to any
     * application".
     *
     * `CASCADE`, not `SET NULL`, exactly as the deferred-FK ledger decided
     * before `applications` landed: NULL already MEANS something here, so
     * `SET NULL` would promote a dead app's install into the unscoped delivery
     * set instead of retiring it.
     */
    applicationId: text().references(() => applications.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('push_tokens_user_id_token_key').on(t.userId, t.token),
    // App-scoped delivery lookup: "this user's installs of these applications".
    index('push_tokens_user_id_application_id_idx').on(t.userId, t.applicationId),
    // No standalone `(user_id)` index: a btree index serves any leading-column
    // prefix, so the unique above already answers every `where user_id = ?`
    // read.
    check('push_tokens_platform_check', sql`${t.platform} in ('ios', 'android', 'web')`),
    check('push_tokens_service_check', sql`${t.service} in ('expo', 'fcm')`),
  ],
);
