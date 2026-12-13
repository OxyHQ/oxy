/**
 * Encryption at rest for the atproto rotation keys Oxy holds for Mention's
 * Bluesky accounts (`atproto_identities.rotation_key_sealed`).
 *
 * The same AES-256-GCM box as `secretBox.ts`, under a DEDICATED key:
 * `ATPROTO_KEY_ENCRYPTION_KEY`, 32 bytes, base64. A rotation key outranks the
 * PDS's own key over a person's Bluesky identity, so it does not share the
 * general server key: rotating that one must never make identities
 * unrecoverable. The row's identity is the additional authenticated data, so a
 * sealed key copied onto another account's row does not open.
 *
 * Unset, the box is closed: {@link atprotoKeyBoxReady} answers false and the
 * routes that need it answer 503. Nothing else in Oxy depends on it.
 */
import { openWithKey, sealWithKey } from './secretBox';

const ENV = 'ATPROTO_KEY_ENCRYPTION_KEY';
const KEY_BYTES = 32;

function encryptionKey(): Buffer | null {
  const value = process.env[ENV]?.trim();
  if (!value) return null;
  const key = Buffer.from(value, 'base64');
  return key.length === KEY_BYTES ? key : null;
}

/** True when the key-encryption key is configured and well-formed. */
export function atprotoKeyBoxReady(): boolean {
  return encryptionKey() !== null;
}

function requiredKey(): Buffer {
  const key = encryptionKey();
  if (!key) throw new Error(`${ENV} is not configured (32 bytes, base64)`);
  return key;
}

function context(userId: string): string {
  return `atproto-rotation|${userId}`;
}

/** Seal a rotation private key (hex) for `userId`. */
export function sealRotationKey(userId: string, privateKeyHex: string): string {
  return sealWithKey(requiredKey(), privateKeyHex, context(userId));
}

/** Open what {@link sealRotationKey} sealed for the same `userId`; throws on tampering. */
export function openRotationKey(userId: string, sealed: string): string {
  return openWithKey(requiredKey(), sealed, context(userId));
}
