import { OxyServer } from '@oxy.so/core/server';
import { createAwsWorkloadCredentialProvider } from '@oxy.so/core/server/aws';
import {
  ClarityError,
  resolveFaviconUrl,
  type ClarityClient,
  type Document,
  type ResolveResult,
} from '@clarity.surf/sdk';
import { clarityForOxyService } from '@clarity.surf/sdk/server';

import { getRedisClient } from '../config/redis';
import { BadRequestError, ServiceUnavailableError } from '../utils/error';
import { logger } from '../utils/logger';

/**
 * Oxy's link to Clarity. A profile link is a Clarity document: Clarity holds the
 * URL, its title, description, image and favicon, and Oxy keeps only the
 * document id, the owner's own title and the link's position. No URL is stored
 * here, so reads go through Clarity every time (with a short-lived cache).
 *
 * The call is made as Oxy's own workload (the same transport the Inbox and
 * Peable clients use), so Clarity authorises it as a first-party caller.
 *
 * The cache has two tiers with ONE lifetime. Every document Clarity hands back
 * (a read, or a resolve during a profile save or a federated refresh) is kept
 * for {@link DOCUMENT_TTL_MS} from the moment Clarity answered, in this process
 * and in Redis, so every oxy-api task reuses it until that same instant. An
 * entry read from Redis keeps its original expiry: a document is never served
 * later than {@link DOCUMENT_TTL_MS} after Clarity said it, which is exactly the
 * bound one task's cache has always had. Without the shared tier a federated
 * refresh resolved the links on one task and the profile read that followed
 * five seconds later (Mention's author check) landed on another task and asked
 * Clarity again: ~90 ms per read, half of Mention's time on
 * `GET /profiles/username/:username` (production, 2026-11-30).
 *
 * Redis is a pure accelerator: when it is absent, slow or failing, a read falls
 * through to Clarity exactly as it did before the tier existed.
 */

/** Most URLs one `indexing.resolve` call takes; Clarity's limit. */
const RESOLVE_BATCH = 25;
/** How long a read of a document is reused before Clarity is asked again. */
const DOCUMENT_TTL_MS = 10 * 60 * 1000;
const DOCUMENT_CACHE_MAX = 5000;
/** Redis key of one document; the version names the stored shape. */
const SHARED_KEY_PREFIX = 'clarity:link-document:v1:';
/**
 * The longest a read waits for the shared tier before asking Clarity. A healthy
 * in-VPC Valkey answers in well under a millisecond; this bounds what a
 * struggling one can add to a profile read, far below the client's own
 * one-second command timeout.
 */
const SHARED_READ_BUDGET_MS = 50;

export interface ClarityLinkDocument {
  id: string;
  canonicalUrl: string;
  title?: string;
  description?: string;
  imageUrl?: string;
  faviconUrl: string | null;
}

/** A URL Clarity has not finished fetching yet; retry later. */
export interface ClarityLinkPending {
  url: string;
  status: 'queued' | 'throttled' | 'unavailable';
}

/** Clarity could not be reached or answered with an error. Answered as a 503: retry later. */
export class ClarityLinkUnavailableError extends ServiceUnavailableError {
  constructor(message = 'Clarity is temporarily unavailable') {
    super(message);
    this.name = 'ClarityLinkUnavailableError';
  }
}

let client: ClarityClient | undefined;

/** Clarity's client over Oxy's workload identity, created once per process. */
function clarity(): ClarityClient {
  client ??= clarityForOxyService(
    new OxyServer({
      baseURL: (process.env.OXY_API_URL ?? 'https://api.oxy.so').replace(/\/$/, ''),
      workloadCredentials: createAwsWorkloadCredentialProvider(),
    }),
  );
  return client;
}

function toLinkDocument(document: Document): ClarityLinkDocument {
  return {
    id: document.id,
    canonicalUrl: document.canonicalUrl,
    title: document.title,
    description: document.description,
    imageUrl: document.imageUrl,
    faviconUrl: document.faviconUrl ?? resolveFaviconUrl(document.canonicalUrl) ?? null,
  };
}

/**
 * Asks Clarity for each URL's document, waiting up to `waitMs` for a crawl that
 * is already running. Returns the document for every URL Clarity has fetched,
 * and the URLs it has not (still queued, throttled or refused).
 */
export async function resolveLinkDocuments(
  urls: readonly string[],
  waitMs: number,
): Promise<{ documents: Map<string, ClarityLinkDocument>; pending: ClarityLinkPending[] }> {
  const documents = new Map<string, ClarityLinkDocument>();
  const pending: ClarityLinkPending[] = [];
  for (let start = 0; start < urls.length; start += RESOLVE_BATCH) {
    const batch = urls.slice(start, start + RESOLVE_BATCH);
    let results: ResolveResult[];
    try {
      ({ data: results } = await clarity().indexing.resolve({ urls: [...batch], waitMs }));
    } catch (error) {
      if (error instanceof ClarityError && error.status < 500) {
        // A client-side refusal (a URL Clarity will never index) is not an outage.
        for (const url of batch) pending.push({ url, status: 'unavailable' });
        continue;
      }
      throw new ClarityLinkUnavailableError();
    }
    const answered: ClarityLinkDocument[] = [];
    for (const result of results) {
      if (result.document) {
        const document = toLinkDocument(result.document);
        answered.push(document);
        documents.set(result.url, document);
      } else {
        const status =
          result.status === 'queued' || result.status === 'throttled'
            ? result.status
            : 'unavailable';
        pending.push({ url: result.url, status });
      }
    }
    rememberEverywhere(answered);
  }
  return { documents, pending };
}

interface CachedDocument {
  document: ClarityLinkDocument;
  expiresAt: number;
}
const documentCache = new Map<string, CachedDocument>();

/** Keep a document in this process until `expiresAt` (by default, a full lifetime from now). */
function remember(document: ClarityLinkDocument, expiresAt = Date.now() + DOCUMENT_TTL_MS): void {
  if (documentCache.size >= DOCUMENT_CACHE_MAX) {
    const oldest = documentCache.keys().next().value;
    if (oldest !== undefined) documentCache.delete(oldest);
  }
  documentCache.set(document.id, { document, expiresAt });
}

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Keep documents Clarity just answered with in this process and in Redis, both
 * expiring at the same instant. The Redis write never delays the caller and
 * never fails it: a lost write only costs another task one Clarity read.
 */
function rememberEverywhere(documents: readonly ClarityLinkDocument[]): void {
  if (documents.length === 0) return;
  const expiresAt = Date.now() + DOCUMENT_TTL_MS;
  for (const document of documents) remember(document, expiresAt);
  const redis = getRedisClient();
  if (redis?.status !== 'ready') return;
  const pipeline = redis.pipeline();
  for (const document of documents) {
    const entry: CachedDocument = { document, expiresAt };
    pipeline.set(SHARED_KEY_PREFIX + document.id, JSON.stringify(entry), 'PX', DOCUMENT_TTL_MS);
  }
  pipeline.exec().catch((error: unknown) => {
    logger.warn('Clarity link-document cache write failed', { error: failureMessage(error) });
  });
}

/** A stored entry, only when it is well formed, for this id, and still within its lifetime. */
function parseSharedEntry(id: string, raw: string | null, now: number): CachedDocument | null {
  if (!raw) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!entry || typeof entry !== 'object') return null;
  const { document, expiresAt } = entry as Partial<CachedDocument>;
  if (
    typeof expiresAt !== 'number' ||
    expiresAt <= now ||
    expiresAt > now + DOCUMENT_TTL_MS ||
    !document ||
    typeof document !== 'object' ||
    document.id !== id ||
    typeof document.canonicalUrl !== 'string'
  ) {
    return null;
  }
  return { document, expiresAt };
}

/**
 * The documents another task already read from Clarity, for these ids. Anything
 * the shared tier cannot answer within {@link SHARED_READ_BUDGET_MS} — Redis
 * absent, not ready, slow or failing, or an entry missing or malformed — is
 * simply not returned, so the caller asks Clarity for it.
 */
async function readShared(ids: readonly string[]): Promise<Map<string, CachedDocument>> {
  const found = new Map<string, CachedDocument>();
  const redis = getRedisClient();
  if (ids.length === 0 || redis?.status !== 'ready') return found;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const values = await Promise.race([
      redis.mget(ids.map((id) => SHARED_KEY_PREFIX + id)),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SHARED_READ_BUDGET_MS);
      }),
    ]);
    if (!values) return found;
    const now = Date.now();
    ids.forEach((id, index) => {
      const entry = parseSharedEntry(id, values[index] ?? null, now);
      if (entry) found.set(id, entry);
    });
  } catch (error) {
    logger.warn('Clarity link-document cache read failed; asking Clarity', {
      error: failureMessage(error),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
  return found;
}

/**
 * The documents for these ids. An id Clarity no longer has comes back `null`:
 * the link is gone upstream, not a transient failure.
 */
export async function readLinkDocuments(
  ids: readonly string[],
): Promise<Map<string, ClarityLinkDocument | null>> {
  const out = new Map<string, ClarityLinkDocument | null>();
  const localMisses: string[] = [];
  const now = Date.now();
  for (const id of new Set(ids)) {
    const cached = documentCache.get(id);
    if (cached && cached.expiresAt > now) out.set(id, cached.document);
    else localMisses.push(id);
  }
  const shared = await readShared(localMisses);
  const misses: string[] = [];
  for (const id of localMisses) {
    const entry = shared.get(id);
    if (!entry) {
      misses.push(id);
      continue;
    }
    // The original expiry, not a fresh lifetime: see the module note.
    remember(entry.document, entry.expiresAt);
    out.set(id, entry.document);
  }
  await Promise.all(
    misses.map(async (id) => {
      try {
        const document = toLinkDocument(await clarity().documents.get(id));
        rememberEverywhere([document]);
        out.set(id, document);
      } catch (error) {
        if (error instanceof ClarityError && error.status === 404) {
          out.set(id, null);
          return;
        }
        throw new ClarityLinkUnavailableError();
      }
    }),
  );
  return out;
}

/** Rejects a link whose URL is not an absolute public http(s) address. */
export function assertLinkUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BadRequestError('A profile link must be an absolute URL', { field: 'linksMetadata' });
  }
  if (parsed.protocol !== 'https:') {
    throw new BadRequestError('A profile link must use https://', { field: 'linksMetadata' });
  }
}
