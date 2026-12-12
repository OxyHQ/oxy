/**
 * Keys of `files.metadata` that only the server writes, never a caller:
 *
 * - `svg`: the record of an SVG's sanitization (ADR 0043 stage 4c); only a
 *   file carrying it is served inline.
 * - `encrypted`: the file is end-to-end encrypted ciphertext (`encryptedFiles.ts`);
 *   it widens who may read a private file, so only the explicit `encrypted`
 *   upload flag sets it.
 * - `encryptedApplicationId`: the application an encrypted file was uploaded
 *   from (`encryptedFiles.ts`), which groups it in the owner's storage and
 *   scopes "free up space".
 */
export const SERVER_OWNED_METADATA_KEYS = ['svg', 'encrypted', 'encryptedApplicationId'] as const;

/** A caller's file metadata without the server-owned keys: a caller-supplied one is dropped. */
export function withoutServerOwnedMetadata(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
  if (!metadata) return metadata ?? undefined;
  if (!SERVER_OWNED_METADATA_KEYS.some((key) => Object.hasOwn(metadata, key))) return metadata;
  const rest: Record<string, unknown> = { ...metadata };
  for (const key of SERVER_OWNED_METADATA_KEYS) delete rest[key];
  return rest;
}
