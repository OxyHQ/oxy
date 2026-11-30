/**
 * Answering Oxy's file holders query (the retention pass's federation cache
 * step, `packages/api/src/services/fileRetention.service.ts`).
 *
 * Oxy keeps an application's media cache under a system namespace
 * (`__federation_media_cache__`) whose files carry no Oxy file references: only
 * the application knows which of them it still points at. Before Oxy removes a
 * cache file, it asks: a synchronous POST to the application's verified
 * file-events endpoint (`oxy.apps.setFilesWebhook`), signed exactly like a file
 * event (`./fileEvents.ts`) —
 *
 *     oxy-event-type: files.holders_query
 *     oxy-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 * — whose body names up to {@link FILE_HOLDERS_QUERY_MAX_IDS} file ids. The
 * application answers within 5 s with a 2xx `{ "held": [...] }`: the ids it
 * still points at, anywhere. Anything else (a non-2xx status, a timeout, a body
 * that is not that JSON) and Oxy keeps every file it asked about. Answering
 * "held" for an id is always safe; leaving one out lets Oxy delete it.
 *
 * ```ts
 * app.post('/webhooks/oxy/files', express.raw({ type: 'application/json' }), async (req, res) => {
 *   if (req.get('oxy-event-type') === FILE_HOLDERS_QUERY_EVENT_TYPE) {
 *     const query = verifyFileHoldersQuery(req.body, req.headers, secret);
 *     return res.json({ held: await stillHeld(query.fileIds) } satisfies FileHoldersAnswer);
 *   }
 *   // … file events
 * });
 * ```
 */
import { rawText, verifyOxySignature, type HeaderBag } from './fileEvents';

/** The `type` (and `oxy-event-type` header) of a holders query. */
export const FILE_HOLDERS_QUERY_EVENT_TYPE = 'files.holders_query';

/** The most file ids one query names. */
export const FILE_HOLDERS_QUERY_MAX_IDS = 2000;

/** The namespaces a holders query asks about. */
export const FILE_HOLDERS_QUERY_NAMESPACES = ['__federation_media_cache__'] as const;
export type FileHoldersQueryNamespace = (typeof FILE_HOLDERS_QUERY_NAMESPACES)[number];

/** One holders query, as Oxy sends it. */
export interface FileHoldersQuery {
  /** Unique per request. */
  id: string;
  type: typeof FILE_HOLDERS_QUERY_EVENT_TYPE;
  occurredAt: string;
  namespace: FileHoldersQueryNamespace;
  /** 1 to {@link FILE_HOLDERS_QUERY_MAX_IDS} distinct Oxy file ids. */
  fileIds: string[];
}

/** The answer Oxy expects: a 2xx with this JSON. Anything else keeps every file. */
export interface FileHoldersAnswer {
  /** The asked ids the application still points at. Ids it was not asked about are ignored. */
  held: string[];
}

/** Why a request was not accepted as a holders query. */
export class FileHoldersQueryVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileHoldersQueryVerificationError';
  }
}

/**
 * Verify one holders query from Oxy and return it. Throws
 * {@link FileHoldersQueryVerificationError} when the signature is missing,
 * malformed or wrong, the timestamp is outside `toleranceSeconds` (default
 * 300) of now, or the body is not a holders query.
 *
 * @param rawBody - The request body EXACTLY as received (not re-serialized JSON).
 * @param headers - The request headers (a Node header object or a fetch `Headers`).
 * @param secret - The `whsec_…` secret `apps.setFilesWebhook` returned.
 */
export function verifyFileHoldersQuery(
  rawBody: string | Uint8Array | ArrayBuffer,
  headers: HeaderBag,
  secret: string,
  options: { toleranceSeconds?: number; now?: Date } = {},
): FileHoldersQuery {
  let text: string;
  try {
    text = rawText(rawBody);
  } catch {
    throw new FileHoldersQueryVerificationError('The body is not UTF-8');
  }
  verifyOxySignature(text, headers, secret, options, FileHoldersQueryVerificationError);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new FileHoldersQueryVerificationError('The body is not JSON');
  }
  const record =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  const fileIds = record?.fileIds;
  if (
    !record ||
    record.type !== FILE_HOLDERS_QUERY_EVENT_TYPE ||
    typeof record.id !== 'string' ||
    typeof record.occurredAt !== 'string' ||
    !(FILE_HOLDERS_QUERY_NAMESPACES as readonly unknown[]).includes(record.namespace) ||
    !Array.isArray(fileIds) ||
    fileIds.length === 0 ||
    fileIds.length > FILE_HOLDERS_QUERY_MAX_IDS ||
    !fileIds.every((id) => typeof id === 'string' && id.length > 0)
  ) {
    throw new FileHoldersQueryVerificationError('The body is not a holders query');
  }
  return {
    id: record.id,
    type: FILE_HOLDERS_QUERY_EVENT_TYPE,
    occurredAt: record.occurredAt,
    namespace: record.namespace as FileHoldersQueryNamespace,
    fileIds: [...new Set(fileIds as string[])],
  };
}
