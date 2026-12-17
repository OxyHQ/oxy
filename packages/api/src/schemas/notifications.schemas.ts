import { utf16MaxLength, utf16MinLength } from '@oxy.so/contracts';
import { z } from 'zod';
import { PUSH_TOKEN_SERVICES } from '../db/schema/pushTokens';

// POST /notifications
export const createNotificationSchema = z.object({
  recipientId: z.string().trim().check(utf16MinLength(1)),
  actorId: z.string().trim().check(utf16MinLength(1)),
  type: z.string().trim().check(utf16MinLength(1)),
  entityId: z.string().trim().check(utf16MinLength(1)),
  entityType: z.string().trim().check(utf16MinLength(1)),
  title: z.string().trim().optional(),
  message: z.string().trim().optional(),
  url: z.string().trim().optional(),
  data: z.record(z.string(), z.any()).optional(),
});

// Params with :id
export const notificationIdParams = z.object({
  id: z.string().trim().check(utf16MinLength(1)),
});

/**
 * POST /notifications/push-token
 *
 * `service` is what the token is a token OF: `expo` (an Expo push token, the
 * Expo apps) or `fcm` (a Firebase Cloud Messaging registration token, a Bloom
 * app on Android). Omitted, it is `expo`, exactly as every registration before
 * the field existed.
 *
 * `deviceId` and `clientId` SCOPE the install. `clientId` is an
 * `ApplicationCredential.publicKey` (`oxy_dk_…`) resolved SERVER-side to an
 * active `Application` — the client never asserts an application id, and an
 * unresolvable value is REJECTED rather than stored unscoped.
 */
export const registerPushTokenSchema = z.object({
  token: z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(512)),
  platform: z.enum(['ios', 'android', 'web']),
  service: z.enum(PUSH_TOKEN_SERVICES).default('expo'),
  deviceId: z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(128)).optional(),
  clientId: z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(128)).optional(),
});

export type RegisterPushTokenBody = z.infer<typeof registerPushTokenSchema>;

// DELETE /notifications/push-token
export const unregisterPushTokenSchema = z.object({
  token: z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(512)),
});

export type UnregisterPushTokenBody = z.infer<typeof unregisterPushTokenSchema>;
