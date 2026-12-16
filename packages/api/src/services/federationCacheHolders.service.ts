/**
 * Which federation media-cache files an application still points at: the
 * holders query the retention pass's `federationCacheOrphans` step asks before
 * it removes a cache file (`fileRetention.service.ts`).
 *
 * A cache file (`__federation_media_cache__`) carries no Oxy file reference;
 * the application that cached it is the only one that knows whether it still
 * uses it. It also owns the file's idleness: Mention evicts an entry nobody
 * has read for 30 days (`federated_media_cache.last_accessed_at`) and deletes
 * the Oxy file itself. Oxy only collects what NO holder points at any more
 * (an eviction whose delete failed, an upload whose row was never written).
 *
 * The query goes to each holder application's verified file-events endpoint,
 * signed exactly like a file event (`fileEvents.service.ts`), the same channel
 * as `stream.key_authorization` (`playSession.service.ts`): a first-party
 * service-to-service request, no person and no scope involved. The contract and
 * the receiving side's verifier are in `@oxy.so/core/server`
 * (`fileHoldersQuery.ts`, `verifyFileHoldersQuery`).
 *
 * It FAILS CLOSED: no holder declared, a holder without a verified endpoint, a
 * non-2xx answer, a timeout, a body that is not `{ held: string[] }` — any of
 * them, for any holder, and the answer is `unanswered`, so nothing is removed.
 */
import crypto from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { readResponseJson, safeFetch } from '@oxy.so/core/server';
import { getDb } from '../config/postgres';
import { FEDERATION_MEDIA_CACHE_HOLDER_APPLICATION_IDS } from '../constants/federationCache';
import { applications } from '../db/schema';
import { logger } from '../utils/logger';
import {
  FILE_EVENT_SIGNATURE_HEADER,
  fileEventSignatureHeader,
  openFileWebhookSecret,
} from './fileEvents.service';

/** `oxy-event-type` of the query; `@oxy.so/core/server` `FILE_HOLDERS_QUERY_EVENT_TYPE`. */
export const FILE_HOLDERS_QUERY_EVENT_TYPE = 'files.holders_query';
/** The most ids one request names; `@oxy.so/core/server` `FILE_HOLDERS_QUERY_MAX_IDS`. */
export const FILE_HOLDERS_QUERY_MAX_IDS = 2000;
/** The holder must send its headers within this, and then its body within it again. */
export const FILE_HOLDERS_QUERY_TIMEOUT_MS = 5_000;
/** 2000 ids of 36 characters, quoted, with room to spare. */
const FILE_HOLDERS_ANSWER_MAX_BYTES = 256 * 1024;

export type FederationCacheHoldersAnswer =
  { answered: true; held: ReadonlySet<string> } | { answered: false; reason: string };

/** One holder's POST: its status and parsed JSON body. */
export type FileHoldersTransport = (request: {
  url: string;
  body: string;
  headers: Record<string, string>;
}) => Promise<{ status: number; body: unknown }>;

async function postHoldersQuery(request: {
  url: string;
  body: string;
  headers: Record<string, string>;
}): Promise<{ status: number; body: unknown }> {
  const result = await safeFetch(request.url, {
    method: 'POST',
    headers: request.headers,
    body: request.body,
    maxRedirects: 0,
    headersTimeoutMs: FILE_HOLDERS_QUERY_TIMEOUT_MS,
    signal: AbortSignal.timeout(FILE_HOLDERS_QUERY_TIMEOUT_MS),
  });
  const answer = await readResponseJson(result.response, {
    maxBytes: FILE_HOLDERS_ANSWER_MAX_BYTES,
    timeoutMs: FILE_HOLDERS_QUERY_TIMEOUT_MS,
  });
  if (answer.kind === 'timeout') throw new Error('holders answer body timed out');
  if (answer.kind === 'error') throw answer.error;
  return { status: result.status, body: answer.kind === 'ok' ? answer.value : null };
}

let transport: FileHoldersTransport = postHoldersQuery;
let holderApplicationIds: readonly string[] = FEDERATION_MEDIA_CACHE_HOLDER_APPLICATION_IDS;

/** For tests: replace how a holder's endpoint is called. */
export function setFileHoldersTransport(next: FileHoldersTransport | null): void {
  transport = next ?? postHoldersQuery;
}

/** For tests: replace the declared holder applications. */
export function setFederationCacheHolderApplications(ids: readonly string[] | null): void {
  holderApplicationIds = ids ?? FEDERATION_MEDIA_CACHE_HOLDER_APPLICATION_IDS;
}

function heldIdsOf(body: unknown): string[] | null {
  if (typeof body !== 'object' || body === null) return null;
  const held = (body as { held?: unknown }).held;
  if (!Array.isArray(held) || !held.every((id) => typeof id === 'string')) return null;
  return held as string[];
}

async function askOneHolder(
  applicationId: string,
  fileIds: readonly string[],
  into: Set<string>,
): Promise<string | null> {
  const [application] = await getDb()
    .select({
      url: applications.filesWebhookUrl,
      secret: applications.filesWebhookSecretCiphertext,
      verifiedAt: applications.filesWebhookVerifiedAt,
      status: applications.status,
    })
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  if (!application || application.status === 'deleted') return 'holder application not found';
  if (!application.url || !application.secret || !application.verifiedAt) {
    return 'holder has no verified file-events endpoint';
  }
  const secret = openFileWebhookSecret(applicationId, application.secret);
  const asked = new Set(fileIds);
  for (let offset = 0; offset < fileIds.length; offset += FILE_HOLDERS_QUERY_MAX_IDS) {
    const chunk = fileIds.slice(offset, offset + FILE_HOLDERS_QUERY_MAX_IDS);
    const id = crypto.randomUUID();
    const body = JSON.stringify({
      id,
      type: FILE_HOLDERS_QUERY_EVENT_TYPE,
      occurredAt: new Date().toISOString(),
      namespace: '__federation_media_cache__',
      fileIds: chunk,
    });
    let answer: { status: number; body: unknown };
    try {
      answer = await transport({
        url: application.url,
        body,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'oxy-event-id': id,
          'oxy-event-type': FILE_HOLDERS_QUERY_EVENT_TYPE,
          [FILE_EVENT_SIGNATURE_HEADER]: fileEventSignatureHeader(secret, body),
        },
      });
    } catch (error) {
      return `holder request failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (answer.status < 200 || answer.status >= 300) return `holder answered ${answer.status}`;
    const held = heldIdsOf(answer.body);
    if (!held) return 'holder answer is not { held: string[] }';
    for (const fileId of held) if (asked.has(fileId)) into.add(fileId);
  }
  return null;
}

/**
 * Ask every declared holder which of `fileIds` it still points at. `held` is
 * the union of their answers; `answered: false` when ANY holder did not answer
 * properly, so the caller keeps every file.
 */
export async function askFederationCacheHolders(
  fileIds: readonly string[],
): Promise<FederationCacheHoldersAnswer> {
  if (fileIds.length === 0) return { answered: true, held: new Set() };
  if (holderApplicationIds.length === 0) {
    return { answered: false, reason: 'no holder application is declared' };
  }
  const held = new Set<string>();
  for (const applicationId of holderApplicationIds) {
    const failure = await askOneHolder(applicationId, fileIds, held);
    if (failure) {
      logger.warn('[FederationCacheHolders] A holder did not answer; keeping every file', {
        applicationId,
        files: fileIds.length,
        reason: failure,
      });
      return { answered: false, reason: failure };
    }
  }
  return { answered: true, held };
}
