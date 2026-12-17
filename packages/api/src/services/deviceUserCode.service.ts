/**
 * The short code of a device sign-in (`auth_sessions.user_code`): drawn at
 * `POST /auth/session/create`, typed by a person on the approval page, and
 * resolved here to the request it names.
 *
 * The code is short enough to type (eight characters of 28, about 38 bits), so
 * it is only ever a key into a LIVE request: pending and unexpired. A code that
 * names an expired, approved, denied or claimed request resolves exactly like
 * one that never existed, so a lookup tells a guesser nothing about which codes
 * were ever issued. The routes add the rest (`routes/auth.ts`): a per-client
 * lookup rate, and a lockout after repeated misses.
 *
 * Full codes are never logged.
 */

import crypto from 'node:crypto';
import { and, eq, gt } from '@oxy.so/db/drizzle';
import {
  DEVICE_USER_CODE_ALPHABET,
  DEVICE_USER_CODE_LENGTH,
  normalizeDeviceUserCode,
} from '@oxy.so/contracts';
import { getDb } from '../config/postgres';
import { authSessions } from '../db/schema/authSessions';

/**
 * A fresh code in its canonical form (`BCDF2345`), each character drawn
 * uniformly from the alphabet by the CSPRNG (`crypto.randomInt` rejects the
 * biased tail, so no symbol is likelier than another).
 */
export function generateDeviceUserCode(): string {
  let code = '';
  for (let index = 0; index < DEVICE_USER_CODE_LENGTH; index += 1) {
    code += DEVICE_USER_CODE_ALPHABET[crypto.randomInt(DEVICE_USER_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * The `authorizeCode` of the live request `typed` names, or `null`: not a
 * code, no such code, or a request that is no longer pending or has expired.
 * One answer for all of them.
 */
export async function resolveDeviceUserCode(typed: string): Promise<string | null> {
  const userCode = normalizeDeviceUserCode(typed);
  if (userCode === null) return null;
  const [row] = await getDb()
    .select({ authorizeCode: authSessions.authorizeCode })
    .from(authSessions)
    .where(
      and(
        eq(authSessions.userCode, userCode),
        eq(authSessions.status, 'pending'),
        gt(authSessions.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return row?.authorizeCode ?? null;
}
