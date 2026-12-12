import { ApiError } from './error';
import { withoutServerOwnedMetadata } from './serverOwnedMetadata';

/**
 * End-to-end encrypted files (Allo's chat attachments).
 *
 * The client encodes and encrypts a file with a fresh key that travels only
 * inside its end-to-end encrypted message, then uploads the CIPHERTEXT with the
 * `encrypted` flag (`POST /assets/upload` field `encrypted=true`, or
 * `POST /assets/uploads` body `encrypted: true`). Oxy stores it:
 *
 * - `private`, always: any other visibility is 400 `ENCRYPTED_FILE_PRIVATE`, on
 *   upload and on every later visibility change;
 * - as `application/octet-stream`, whatever type the client declared;
 * - with the server-owned `metadata.encrypted = true` (a caller never sets or
 *   removes it through `metadata`, `serverOwnedMetadata.ts`);
 * - never processed: no renditions, probe or thumbnails, and never on the CDN;
 * - with the server-owned `metadata.encryptedApplicationId`: the application it
 *   was uploaded from, when the request says which
 *   (`services/encryptedFileStorage.service.ts`).
 *
 * Nobody but its app can open one, so it is not one of the owner's files to
 * browse: the library and the trash (`GET /assets`) leave it out, and the
 * owner's storage (`GET /storage/usage`) shows each application's encrypted
 * files as one item they can free (`DELETE /storage/encrypted/:application`).
 *
 * Reading (`mediaPrivacyService.checkMediaAccess`): the owner as always, and any
 * SIGNED-IN person who has its id, subject to supervision, mutual block and
 * restriction exactly as an unlisted file is. The bytes are ciphertext; whoever
 * may decrypt them is decided by the message that carries the key. Anonymous
 * callers are refused.
 */
export const ENCRYPTED_FILE_MIME = 'application/octet-stream';

/** The server-owned metadata key naming the application an encrypted file was uploaded from. */
export const ENCRYPTED_FILE_APPLICATION_KEY = 'encryptedApplicationId';

/** The error code of an encrypted file asked to be anything but private. */
export const ENCRYPTED_FILE_PRIVATE = 'ENCRYPTED_FILE_PRIVATE';

/** The error code of an encrypted upload whose bytes the owner already holds as a plain file. */
export const ENCRYPTED_FILE_CONFLICT = 'ENCRYPTED_FILE_CONFLICT';

interface EncryptedFileShape {
  mime: string;
  visibility: string;
  ownerUserId?: string | null;
  ownerApplicationId?: string | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * Whether a stored file is an end-to-end encrypted one: a PERSON's private
 * `application/octet-stream` file the server marked `metadata.encrypted`.
 */
export function isEncryptedFile(file: EncryptedFileShape): boolean {
  return (
    file.metadata?.encrypted === true &&
    file.visibility === 'private' &&
    file.mime === ENCRYPTED_FILE_MIME &&
    Boolean(file.ownerUserId) &&
    !file.ownerApplicationId
  );
}

/**
 * The metadata an encrypted upload is stored with: the caller's, minus server
 * keys, plus the mark and, when known, the application it came from.
 */
export function encryptedFileMetadata(
  metadata: Record<string, unknown> | null | undefined,
  applicationId?: string | null,
): Record<string, unknown> {
  return {
    ...(withoutServerOwnedMetadata(metadata) ?? {}),
    encrypted: true,
    ...(applicationId ? { [ENCRYPTED_FILE_APPLICATION_KEY]: applicationId } : {}),
  };
}

/** The application an encrypted file was uploaded from, or null when none was recorded. */
export function encryptedFileApplicationId(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  const value = metadata?.[ENCRYPTED_FILE_APPLICATION_KEY];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** 400 unless `visibility` is absent or `private`: an encrypted file is only ever private. */
export function assertEncryptedVisibility(visibility: string | null | undefined): void {
  if (visibility !== undefined && visibility !== null && visibility !== 'private') {
    throw new ApiError(400, 'An encrypted file is always private', ENCRYPTED_FILE_PRIVATE);
  }
}

/**
 * An encrypted upload of bytes the owner already holds answers that file only
 * when it is encrypted too: their plain file of the same bytes (which a fresh
 * key makes all but impossible) must neither become readable by others nor
 * stand in for ciphertext nobody else may read. 409 {@link ENCRYPTED_FILE_CONFLICT}.
 */
export function assertSameEncryption(existing: EncryptedFileShape): void {
  if (!isEncryptedFile(existing)) {
    throw new ApiError(
      409,
      'These bytes are already one of your files, not an encrypted one',
      ENCRYPTED_FILE_CONFLICT,
    );
  }
}

/**
 * The multipart `encrypted` field: `true`/`1` turns it on, absent/`false`/`0`
 * leaves it off, anything else is a 400 (a typo must not upload a plain file).
 */
export function parseEncryptedField(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false;
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  throw new ApiError(400, 'encrypted must be true or false', 'INVALID_ENCRYPTED_FLAG');
}
