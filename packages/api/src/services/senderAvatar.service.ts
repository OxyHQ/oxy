import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import { and, inArray, isNotNull, sql } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { senderAvatarIsFresh, senderAvatars } from '../db/schema/senderAvatars';
import { users } from '../db/schema/users';
import { extractUsername } from '../config/email.config';
import { logger } from '../utils/logger';
import { tracedFetch } from '../utils/tracedFetch';

const CACHE_TTL_DAYS = 7;
const BIMI_DNS_TIMEOUT_MS = 1500;

/** Background resolutions running at once, per process. */
const RESOLVE_CONCURRENCY = 4;
/**
 * Background resolutions held at once, running or waiting, per process. One
 * past this is dropped rather than queued: the sender is still a miss on its
 * next view, which queues it again.
 */
const MAX_PENDING_RESOLUTIONS = 500;

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain']);
const PRIVATE_IPV4_RANGES: Array<[number, number]> = [
  [0x00000000, 0xff000000], // 0.0.0.0/8
  [0x0a000000, 0xff000000], // 10.0.0.0/8
  [0x7f000000, 0xff000000], // 127.0.0.0/8
  [0xa9fe0000, 0xffff0000], // 169.254.0.0/16
  [0xac100000, 0xfff00000], // 172.16.0.0/12
  [0xc0000000, 0xffffff00], // 192.0.0.0/24
  [0xc0000200, 0xffffff00], // 192.0.2.0/24
  [0xc0a80000, 0xffff0000], // 192.168.0.0/16
  [0xc6336400, 0xffffff00], // 198.51.100.0/24
  [0xcb007100, 0xffffff00], // 203.0.113.0/24
  [0xe0000000, 0xf0000000], // 224.0.0.0/4
  [0xf0000000, 0xf0000000], // 240.0.0.0/4
];

/** Build a base64-encoded proxy path for an external URL. */
function proxyPath(url: string): string {
  const encoded = Buffer.from(url, 'utf-8').toString('base64');
  return `/email/proxy?url=${encodeURIComponent(encoded)}`;
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function isPrivateOrReservedIp(host: string): boolean {
  if (net.isIPv4(host)) {
    const value = ipv4ToInt(host);
    return PRIVATE_IPV4_RANGES.some(([range, mask]) => (value & mask) === range);
  }

  if (!net.isIPv6(host)) return false;

  const normalized = host.toLowerCase();
  return (
    normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe80:') ||
    normalized.startsWith('::ffff:127.') ||
    normalized.startsWith('::ffff:10.') ||
    normalized.startsWith('::ffff:192.168.') ||
    /^::ffff:172\.(1[6-9]|2[0-9]|3[01])\./.test(normalized)
  );
}

function isSafePublicHostname(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.$/, '');
  if (!host || BLOCKED_HOSTNAMES.has(host) || isPrivateOrReservedIp(host)) return false;
  if (host.includes(':')) return false;
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host);
}

/**
 * Race a promise against a timeout so a slow/hung resolver can never stall the
 * caller. The losing branch is discarded and the timer is always cleared.
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('BIMI DNS lookup timed out')), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Look up BIMI DNS TXT record for a domain.
 * Returns the logo URL (l= tag) or null.
 *
 * BIMI record format: "v=BIMI1; l=https://example.com/logo.svg; a=..."
 * Published at: default._bimi.<domain>
 */
async function lookupBimi(domain: string): Promise<string | null> {
  if (!isSafePublicHostname(domain)) return null;

  try {
    const records = await withTimeout(
      dns.resolveTxt(`default._bimi.${domain}`),
      BIMI_DNS_TIMEOUT_MS,
    );
    for (const parts of records) {
      const record = parts.join('');
      if (!/^v=bimi1\s*(?:;|$)/i.test(record)) continue;
      // BIMI tags are semicolon-delimited; whitespace between tags is optional.
      const tags = record.split(';').map((tag) => tag.trim());
      const logos = tags.filter((tag) => /^l\s*=/i.test(tag));
      if (logos.length !== 1) continue;
      try {
        const logo = new URL(logos[0].slice(logos[0].indexOf('=') + 1).trim());
        if (logo.protocol === 'https:' && !logo.username && !logo.password) return logo.href;
      } catch {
        // An invalid logo tag must not prevent the other avatar sources.
      }
    }
  } catch {
    // No BIMI record or DNS failure
  }
  return null;
}

/**
 * Resolve avatar for a single email address.
 * Returns a relative path (prepend API base URL on the client) or null.
 */
async function resolveAvatar(email: string): Promise<{
  avatarPath: string | null;
  source: 'oxy' | 'bimi' | 'gravatar' | 'favicon' | 'none';
}> {
  const normalized = email.trim().toLowerCase();

  // 1. Oxy user — look up by username
  const username = extractUsername(normalized);
  if (username) {
    try {
      // `lower(btrim(username))`, matching `users_lower_username_key`. A plain
      // equality is correct-looking, case-sensitive, and would not use the index.
      const [user] = await getDb()
        .select({ avatar: users.avatar })
        .from(users)
        .where(sql`lower(btrim(${users.username})) = lower(btrim(${username}))`)
        .limit(1);
      if (user?.avatar) {
        return { avatarPath: `/api/assets/${user.avatar}/stream`, source: 'oxy' };
      }
    } catch {
      // User lookup failed — continue to fallbacks
    }
  }

  // 2. BIMI — DNS TXT record lookup for brand logo
  const domain = normalized.split('@')[1];
  if (domain) {
    const bimiLogo = await lookupBimi(domain);
    if (bimiLogo) {
      return { avatarPath: proxyPath(bimiLogo), source: 'bimi' };
    }
  }

  // 3. Gravatar — HEAD check against the fixed Gravatar host only
  const md5Hash = crypto.createHash('md5').update(normalized).digest('hex');
  const gravatarUrl = `https://www.gravatar.com/avatar/${md5Hash}?d=404&s=80`;
  try {
    const res = await tracedFetch(gravatarUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    if (res.ok) {
      return { avatarPath: proxyPath(gravatarUrl), source: 'gravatar' };
    }
  } catch {
    // Gravatar check failed — continue
  }

  // 4. Clarity discovers and serves favicons. A guessed /favicon.ico is not
  // evidence that an image exists. Probe only this fixed first-party origin,
  // sending the public domain alone; never send an address or follow redirects.
  if (domain && isSafePublicHostname(domain)) {
    const faviconUrl = `https://api.clarity.surf/favicons/${domain}`;
    try {
      const response = await tracedFetch(faviconUrl, {
        method: 'HEAD',
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
      });
      if (response.ok && /^image\//i.test(response.headers.get('content-type') ?? '')) {
        return { avatarPath: proxyPath(faviconUrl), source: 'favicon' };
      }
    } catch {
      // No available icon: the client renders its normal initials fallback.
    }
  }

  return { avatarPath: null, source: 'none' };
}

/** Reject legacy guessed favicons and BIMI URLs containing another record tag. */
function isCurrentAvatar(cached: { avatarPath: string | null; source: string }): boolean {
  if (cached.source !== 'favicon' && cached.source !== 'bimi') return true;
  if (!cached.avatarPath) return false;
  try {
    const path = new URL(cached.avatarPath, 'https://api.oxy.so');
    const encoded = path.searchParams.get('url');
    if (path.pathname !== '/email/proxy' || !encoded) return false;
    const url = new URL(Buffer.from(encoded.replace(/ /g, '+'), 'base64').toString('utf-8'));
    return cached.source === 'bimi'
      ? url.protocol === 'https:' && !url.href.includes(';')
      : url.origin === 'https://api.clarity.surf' && url.pathname.startsWith('/favicons/');
  } catch {
    return false;
  }
}

/**
 * Resolve a single sender's avatar with DB caching.
 *
 * The read carries `senderAvatarIsFresh()`, so no background job is part of
 * this table's correctness (`CONVENTIONS.md`, class (B)): an expired row that the sweep has not reached yet simply misses
 * and falls through to the resolve-and-upsert path below — which is what an
 * expired row was always supposed to cause.
 */
export async function getAvatarPath(email: string): Promise<string | null> {
  const normalized = email.trim().toLowerCase();

  // Check cache
  const [cached] = await getDb()
    .select({ avatarPath: senderAvatars.avatarPath, source: senderAvatars.source })
    .from(senderAvatars)
    .where(and(sql`${senderAvatars.email} = ${normalized}`, senderAvatarIsFresh()))
    .limit(1);
  if (cached && isCurrentAvatar(cached)) {
    return cached.avatarPath;
  }

  // Resolve and cache
  const { avatarPath, source } = await resolveAvatar(normalized);
  const expiresAt = new Date(Date.now() + CACHE_TTL_DAYS * 24 * 60 * 60 * 1000);
  const resolvedAt = new Date();

  await getDb()
    .insert(senderAvatars)
    .values({ email: normalized, avatarPath, source, resolvedAt, expiresAt })
    .onConflictDoUpdate({
      target: senderAvatars.email,
      set: { avatarPath, source, resolvedAt, expiresAt },
    });

  return avatarPath;
}

/** The address being resolved in the background, by normalized address. */
const inFlight = new Map<string, Promise<void>>();
/** Resolutions waiting for one of the {@link RESOLVE_CONCURRENCY} slots. */
const waiting: Array<() => void> = [];
let running = 0;
let stopping = false;

async function acquireSlot(): Promise<void> {
  if (running < RESOLVE_CONCURRENCY) {
    running++;
    return;
  }
  // `releaseSlot` hands its slot straight over, so `running` stays as it is.
  await new Promise<void>((resolve) => waiting.push(resolve));
}

function releaseSlot(): void {
  const next = waiting.shift();
  if (next) next();
  else running--;
}

/**
 * Resolve a missed sender off the request path: once per address however many
 * reads miss it meanwhile, a few at a time. {@link getAvatarPath} checks the
 * cache again first, so an address another task has just stored costs no
 * request. Nothing here rejects — a failure is a sender without an avatar.
 */
function resolveInBackground(email: string): void {
  if (stopping || inFlight.has(email) || inFlight.size >= MAX_PENDING_RESOLUTIONS) return;
  const task = (async () => {
    await acquireSlot();
    try {
      if (!stopping) await getAvatarPath(email);
    } catch (error) {
      logger.debug('Sender avatar resolution failed', {
        component: 'senderAvatar',
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      releaseSlot();
    }
  })().finally(() => inFlight.delete(email));
  inFlight.set(email, task);
}

/** Wait until every background resolution started so far, and any it queued, has finished. */
export async function settleAvatarResolutions(): Promise<void> {
  while (inFlight.size > 0) {
    await Promise.all(inFlight.values());
  }
}

/**
 * Shutdown: start nothing more, drop what is still waiting for a slot, and
 * wait for the few already running — each bounded by its lookups' timeouts —
 * so none of them writes after Postgres is closed.
 */
export async function stopAvatarResolutions(): Promise<void> {
  stopping = true;
  for (const start of waiting.splice(0)) {
    // Each one gives its slot back when it ends, like a task that ran.
    running++;
    start();
  }
  await settleAvatarResolutions();
}

/**
 * The Oxy accounts among these addresses that have an avatar, by address. One
 * query, through `users_lower_username_key` as the single lookup in
 * {@link resolveAvatar} is. A failed lookup is no avatar, as it is there.
 */
async function oxyAvatarsOf(emails: string[]): Promise<Map<string, string>> {
  const byUsername = new Map<string, string>();
  for (const email of emails) {
    const username = extractUsername(email)?.trim();
    if (username) byUsername.set(username, email);
  }
  const found = new Map<string, string>();
  if (byUsername.size === 0) return found;
  try {
    const rows = await getDb()
      .select({ username: sql<string>`lower(btrim(${users.username}))`, avatar: users.avatar })
      .from(users)
      .where(
        and(
          inArray(sql`lower(btrim(${users.username}))`, [...byUsername.keys()]),
          isNotNull(users.avatar),
        ),
      );
    for (const row of rows) {
      const email = byUsername.get(row.username);
      if (email && row.avatar) found.set(email, `/api/assets/${row.avatar}/stream`);
    }
  } catch (error) {
    logger.debug('Oxy sender avatar lookup failed', {
      component: 'senderAvatar',
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return found;
}

/**
 * Batch-resolve sender avatars. Returns a map of email → relative avatar path,
 * with an entry for every address.
 *
 * Nothing here waits on the network. Cache hits are returned as stored, and an
 * Oxy account's avatar is read from `users` in one query. Every other miss is
 * `null` now and resolved in the background, so the sender has its avatar from
 * the next read on — the BIMI, Gravatar and favicon lookups take up to ten
 * seconds per address, which a mail list must not wait for.
 */
export async function getAvatarPathsBatch(emails: string[]): Promise<Map<string, string | null>> {
  const unique = [...new Set(emails.map((e) => e.trim().toLowerCase()))];
  const result = new Map<string, string | null>();

  if (unique.length === 0) return result;

  // Bulk cache lookup — same freshness predicate as the single read, so a stale
  // row is a MISS here too rather than a served stale avatar.
  const cached = await getDb()
    .select({
      email: senderAvatars.email,
      avatarPath: senderAvatars.avatarPath,
      source: senderAvatars.source,
    })
    .from(senderAvatars)
    .where(and(inArray(senderAvatars.email, unique), senderAvatarIsFresh()));
  const cachedMap = new Map(cached.filter(isCurrentAvatar).map((c) => [c.email, c.avatarPath]));

  const misses: string[] = [];
  for (const email of unique) {
    const hit = cachedMap.get(email);
    if (hit !== undefined) {
      result.set(email, hit);
    } else {
      misses.push(email);
    }
  }
  if (misses.length === 0) return result;

  const oxyAvatars = await oxyAvatarsOf(misses);
  for (const email of misses) {
    result.set(email, oxyAvatars.get(email) ?? null);
    // An Oxy account too, so its row is cached like any other sender's.
    resolveInBackground(email);
  }

  return result;
}
