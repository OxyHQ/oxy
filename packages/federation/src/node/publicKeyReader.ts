/**
 * Read the public key behind a keyId for signature verification, and nothing
 * else.
 *
 * `ActorResolver.fetchPublicKey` reads an unknown signer the way it reads any
 * actor: the row is stored and an Oxy identity is resolved for it. A receiver
 * that wants to verify FIRST and admit the sender only after its own checks uses
 * this instead. It writes nothing but its key cache: no actor row, no identity,
 * no tombstone.
 *
 * A key is returned only when its ownership is established from documents the
 * keyId's own origin serves:
 *
 *  1. the keyId (without its fragment) names the actor, or a key document naming
 *     the owner (see `keyDocumentOwner`), on the same origin;
 *  2. the owner's document is served at its own `id`, as an ActivityPub media
 *     type, with every redirect kept on that origin;
 *  3. that actor publishes the keyId as its `publicKey.id` (or the keyId is the
 *     actor's own URI), claims no other `owner` for it, and the PEM parses.
 *
 * Documents are read only through the app's signed fetch, over its SSRF-safe
 * transport, within a byte cap and one deadline for the whole lookup. An app's
 * `fetchActorDocument` is deliberately NOT used: it may resolve identities.
 */

import crypto from 'node:crypto';
import { apIri, apList, isActivityPubMediaType } from '../apValue';
import type { FetchPublicKey, FetchPublicKeyOptions } from '../httpSignature';
import { asRecord, asString, keyDocumentOwner } from './actorResolver';
import { readBoundedResponseJson } from './boundedBody';
import type { SignedFetch } from './signedFetch';

/** A public key and the actor that owns it. */
export interface VerificationKey {
  publicKeyPem: string;
  actorUri: string;
}

/** What is remembered about one keyId. */
export interface PublicKeyCacheEntry {
  /** The key, or null when it could not be established. */
  key: VerificationKey | null;
  /** When its origin was last asked (epoch milliseconds). */
  checkedAt: number;
  /** When the entry stops counting (epoch milliseconds); a store may use it as its TTL. */
  expiresAt: number;
}

/**
 * Where read keys are remembered: the app's (Redis, shared by its tasks) or
 * {@link createMemoryPublicKeyCache}. A throw is treated as a miss.
 */
export interface PublicKeyCache {
  get(
    keyId: string,
  ): Promise<PublicKeyCacheEntry | null | undefined> | PublicKeyCacheEntry | null | undefined;
  set(keyId: string, entry: PublicKeyCacheEntry): Promise<void> | void;
}

/** Adapters + limits a {@link PublicKeyReader} is built from. */
export interface PublicKeyReaderConfig {
  /** The app's signed AP GET, over its SSRF-safe single-hop transport. */
  signedFetch: SignedFetch;
  /** Per-instance blocked-domain check; a blocked host is never asked. */
  isBlockedDomain: (domain: string) => boolean;
  /**
   * Keys the app already holds, read and never written. Consulted when the cache
   * holds no key, except on a `refresh`. A rotated key read here is not written
   * back, so the app refreshes that actor once it admits the delivery.
   */
  store?: {
    findActorByPublicKeyId(keyId: string): Promise<{ uri: string; publicKeyPem?: string } | null>;
  };
  /** Default: an in-process cache of {@link DEFAULT_CACHE_MAX_ENTRIES} keyIds. */
  cache?: PublicKeyCache;
  /** How long an established key is remembered. Default one hour. */
  keyTtlMs?: number;
  /** How long a keyId that yielded no key is not asked again. Default one minute. */
  failureTtlMs?: number;
  /** Deadline for the whole lookup, every request and body included. Default 10 s. */
  timeoutMs?: number;
  /** Largest document accepted, in bytes. Default 1 MiB. */
  maxDocumentBytes?: number;
  /** Diagnostics sink. */
  logger?: { info(message: string): void; warn(message: string, detail?: unknown): void };
}

/** The reader: {@link FetchPublicKey} for `verifyHttpSignature` / the actor router. */
export interface PublicKeyReader {
  fetchPublicKey: FetchPublicKey;
}

const DEFAULT_CACHE_MAX_ENTRIES = 2000;
const DEFAULT_KEY_TTL_MS = 60 * 60 * 1000;
const DEFAULT_FAILURE_TTL_MS = 60 * 1000;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_DOCUMENT_BYTES = 1024 * 1024;
/**
 * A key read this recently is current: a signature that fails against it does
 * not have it read again, since anyone can send a bad one naming a real keyId.
 */
const MIN_REFETCH_INTERVAL_MS = 60 * 1000;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUS_CODES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const MAX_KEY_ID_LENGTH = 2048;
const MAX_PEM_LENGTH = 16 * 1024;
const AP_CONTENT_TYPE = 'application/activity+json';

/** A bounded in-process {@link PublicKeyCache}; the oldest entry makes room. */
export function createMemoryPublicKeyCache(
  maxEntries: number = DEFAULT_CACHE_MAX_ENTRIES,
): PublicKeyCache {
  const entries = new Map<string, PublicKeyCacheEntry>();
  return {
    get(keyId) {
      const entry = entries.get(keyId);
      if (entry && entry.expiresAt <= Date.now()) {
        entries.delete(keyId);
        return undefined;
      }
      return entry;
    },
    set(keyId, entry) {
      entries.delete(keyId);
      if (entries.size >= maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      entries.set(keyId, entry);
    },
  };
}

/** An http(s) URL without credentials, or null. */
function webUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

/** Whether two URLs share scheme, host and port exactly (no `www.` equivalence). */
function isSameOrigin(a: string, b: string): boolean {
  const origin = webUrl(a)?.origin;
  return origin !== undefined && origin === webUrl(b)?.origin;
}

/** A URL as the document it names: normalized, without the fragment. */
function documentUrl(value: string): string | null {
  const url = webUrl(value);
  if (!url) return null;
  url.hash = '';
  return url.href;
}

interface ReadDocument {
  document: Record<string, unknown>;
  /** The URL that served it. */
  url: string;
}

/** One lookup's deadline, shared by every request it makes. */
interface Deadline {
  signal: AbortSignal;
  at: number;
  /** Rejects when the deadline passes, for a transport that ignores the signal. */
  expired: Promise<never>;
}

/** Build a {@link PublicKeyReader} from an app's transports. */
export function createPublicKeyReader(config: PublicKeyReaderConfig): PublicKeyReader {
  const cache = config.cache ?? createMemoryPublicKeyCache();
  const keyTtlMs = config.keyTtlMs ?? DEFAULT_KEY_TTL_MS;
  const failureTtlMs = config.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = config.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  /** Lookups under way, by keyId: concurrent signatures share one. */
  const inFlight = new Map<string, Promise<VerificationKey | null>>();

  /** GET one document, following redirects only within `keyId`'s origin. */
  async function readDocument(
    target: string,
    keyId: string,
    deadline: Deadline,
  ): Promise<ReadDocument | null> {
    let current = documentUrl(target);
    for (let hop = 0; current && hop <= MAX_REDIRECTS; hop++) {
      if (!isSameOrigin(current, keyId)) return null;
      deadline.signal.throwIfAborted();
      const request = config.signedFetch(current, AP_CONTENT_TYPE, {
        redirect: 'manual',
        signal: deadline.signal,
      });
      let res: Response;
      try {
        res = await Promise.race([request, deadline.expired]);
      } catch (err) {
        // An answer that arrives after the deadline still has a stream to release.
        request.then((late) => late.body?.cancel()).catch(() => {});
        throw err;
      }

      if (REDIRECT_STATUS_CODES.has(res.status)) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        current = location ? documentUrl(new URL(location, current).href) : null;
        continue;
      }
      // `res.url` is empty for a synthesized response; when set it must agree.
      if (!res.ok || (res.url && !isSameOrigin(res.url, keyId))) {
        await res.body?.cancel().catch(() => {});
        config.logger?.info(`[FedSync] key lookup ${keyId}: ${current} answered ${res.status}`);
        return null;
      }
      if (!isActivityPubMediaType(res.headers.get('content-type'))) {
        await res.body?.cancel().catch(() => {});
        config.logger?.info(`[FedSync] key lookup ${keyId}: ${current} is not ActivityPub`);
        return null;
      }
      const document = await readBoundedResponseJson(res, {
        maxBytes,
        timeoutMs: Math.max(1, deadline.at - Date.now()),
      });
      return { document, url: current };
    }
    return null;
  }

  /**
   * The owner a document read for a non-fragment `keyId` names. `publicKey` may
   * be a list: the entry for `keyId` is the one read, any entry when the document
   * is the actor signing with its own URI.
   */
  function namedOwner(document: Record<string, unknown>, keyId: string): string | undefined {
    const keys = apList(document.publicKey);
    const publicKey = keys.find((entry) => apIri(entry) === keyId) ?? keys[0];
    return keyDocumentOwner({ ...document, publicKey }, keyId);
  }

  /** The key `actor` publishes under `keyId`, when it does. */
  function ownedKey(actor: Record<string, unknown>, keyId: string): VerificationKey | null {
    const actorUri = asString(actor.id);
    if (!actorUri) return null;
    const keys = apList(actor.publicKey).map(asRecord);
    const key =
      keys.find((entry) => entry && apIri(entry.id) === keyId) ??
      (actorUri === keyId ? keys[0] : undefined);
    if (!key) return null;
    if (key.owner !== undefined && key.owner !== null && apIri(key.owner) !== actorUri) return null;
    const publicKeyPem = asString(key.publicKeyPem);
    if (!publicKeyPem || publicKeyPem.length > MAX_PEM_LENGTH) return null;
    try {
      crypto.createPublicKey(publicKeyPem);
    } catch {
      return null;
    }
    return { publicKeyPem, actorUri };
  }

  async function readFromOrigin(keyId: string): Promise<VerificationKey | null> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`Key lookup did not end within ${timeoutMs} ms`);
        controller.abort(err);
        reject(err);
      }, timeoutMs);
    });
    expired.catch(() => {});
    const deadline: Deadline = { signal: controller.signal, at: Date.now() + timeoutMs, expired };

    try {
      const first = await readDocument(keyId, keyId, deadline);
      if (!first) return null;

      // A fragment names the actor document it is part of; any other keyId is a
      // document that says who owns it.
      const owner = keyId.includes('#')
        ? asString(first.document.id)
        : namedOwner(first.document, keyId);
      const ownerUrl = owner ? documentUrl(owner) : null;
      if (!owner || !ownerUrl || !isSameOrigin(owner, keyId)) return null;

      // Only the document served AT the owner's id speaks for the owner.
      const isOwnDocument = (read: ReadDocument): boolean =>
        asString(read.document.id) === owner && read.url === ownerUrl;
      const actor = isOwnDocument(first) ? first : await readDocument(owner, keyId, deadline);
      if (!actor || !isOwnDocument(actor)) return null;

      const key = ownedKey(actor.document, keyId);
      if (!key) {
        config.logger?.warn(`[FedSync] refusing key ${keyId}: its owner does not publish it`);
      }
      return key;
    } catch (err) {
      config.logger?.warn(`[FedSync] could not read key ${keyId}:`, err);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function cached(keyId: string): Promise<PublicKeyCacheEntry | undefined> {
    try {
      const entry = await cache.get(keyId);
      return entry && entry.expiresAt > Date.now() ? entry : undefined;
    } catch (err) {
      config.logger?.warn('[FedSync] public key cache read failed:', err);
      return undefined;
    }
  }

  async function remember(keyId: string, entry: PublicKeyCacheEntry): Promise<void> {
    try {
      await cache.set(keyId, entry);
    } catch (err) {
      config.logger?.warn('[FedSync] public key cache write failed:', err);
    }
  }

  async function lookUp(
    keyId: string,
    previous: PublicKeyCacheEntry | undefined,
  ): Promise<VerificationKey | null> {
    const key = await readFromOrigin(keyId);
    const now = Date.now();
    if (key) {
      await remember(keyId, { key, checkedAt: now, expiresAt: now + keyTtlMs });
    } else if (previous?.key) {
      // A failed re-read says nothing against the key already established.
      await remember(keyId, { ...previous, checkedAt: now });
    } else {
      await remember(keyId, { key: null, checkedAt: now, expiresAt: now + failureTtlMs });
    }
    return key;
  }

  async function fetchPublicKey(
    keyId: string,
    options: FetchPublicKeyOptions = {},
  ): Promise<VerificationKey | null> {
    if (keyId.length > MAX_KEY_ID_LENGTH) return null;
    const url = webUrl(keyId);
    if (!url) return null;

    const entry = await cached(keyId);
    if (options.refresh) {
      if (entry && Date.now() - entry.checkedAt < MIN_REFETCH_INTERVAL_MS) return entry.key;
    } else {
      // A key read from the origin is newer than the copy the app holds, which
      // this reader never updates: after a rotation the old one must not return.
      if (entry?.key) return entry.key;
      const stored = await config.store?.findActorByPublicKeyId(keyId);
      if (stored?.publicKeyPem) {
        return { publicKeyPem: stored.publicKeyPem, actorUri: stored.uri };
      }
      if (entry) return null;
    }

    if (config.isBlockedDomain(url.hostname.toLowerCase())) return null;

    let pending = inFlight.get(keyId);
    if (!pending) {
      pending = lookUp(keyId, entry).finally(() => {
        inFlight.delete(keyId);
      });
      inFlight.set(keyId, pending);
    }
    return pending;
  }

  return { fetchPublicKey };
}
