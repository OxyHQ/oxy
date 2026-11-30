/**
 * Outbound activity delivery + the follow lifecycle (Follow / Undo(Follow) /
 * Accept(Follow)) and the `Update(Person)` actor rebroadcast.
 *
 * The delivery TRANSPORT (sign → SSRF-safe POST → BullMQ / durable fallback queue),
 * the shared-inbox dedup fan-out, and the follow-protocol activity shapes are the
 * SAME across every Oxy app, so they live here — behaviour-identical to Mention's
 * former `FollowService` delivery half. Everything app-specific is injected:
 *
 *  - private-key CUSTODY stays behind the {@link DeliveryKeys} adapter (Mention:
 *    oxy-api `/federation/sign` + `/federation/public-key`); the key never enters
 *    this package,
 *  - the SSRF-safe single-hop POST + the BullMQ enqueue + the durable
 *    fallback are the {@link DeliveryTransport}, so the delivery policy stays in
 *    one place (Mention's `fetchUpstreamSingleHop` + `FederationDeliveryQueue`),
 *  - the AP-specific `FederatedActor` / `FederatedFollow` rows stay in the app DB
 *    behind the {@link DeliveryActorStore} / {@link DeliveryFollowStore} adapters
 *    ("bring your own store" — no data move),
 *  - the actor cache refresh (for a follow whose target inbox is not yet known),
 *    the consent gate, the actor-profile resolver, the banner, and the local-actor
 *    builder are all injected.
 *
 * The CONTENT federate methods (build the Note / boost / like) STAY in the app and
 * call `deliverToFollowers` / `deliverActivity` / `queueDelivery` here.
 */

import { randomUUID } from 'node:crypto';
import type { AccountKind } from '@oxy.so/contracts';
import { AP_CONTEXT } from '../apContext';
import { readBodyChunks } from './boundedBody';
import { signRequest, type HttpSignatureSigner } from '../httpSignature';
import type { UrlBuilders } from '../urls';
import type { LocalActorBuilder } from '../actorObject';
import { buildActorDeleteActivity } from './goneActor';

/** Total time budget for a single delivery POST (connect + response headers). */
const DELIVER_ACTIVITY_TIMEOUT_MS = 15000;
/** How many bytes of a failed-delivery response body are read for the debug log. */
const DELIVERY_RESPONSE_PREVIEW_MAX_BYTES = 1024;
/** Deadline for reading that preview once the response headers arrived. */
const DELIVERY_RESPONSE_PREVIEW_TIMEOUT_MS = 5_000;

/** The ActivityStreams public collection — the `to` addressee of a public activity. */
const AP_PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

/** Trusted sender metadata supplied by the application or its durable job. */
export interface DeliveryAuthorizationContext {
  activity: Readonly<Record<string, unknown>>;
  senderAccountId: string;
}

/** A definitive refusal: workers must discard, not retry or count a delivery. */
export class DeliveryAuthorizationDeniedError extends Error {
  readonly code = 'DELIVERY_AUTHORIZATION_DENIED';

  constructor() {
    super('Outbound federation delivery is not authorized');
    this.name = 'DeliveryAuthorizationDeniedError';
  }
}

/** Minimal logging sink the delivery service writes to. */
export interface DeliveryLogger {
  debug(message: string, detail?: unknown): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string, detail?: unknown): void;
}

/**
 * Private-key custody for outbound signing. The private key NEVER enters this
 * package — `getPublicKey` returns only the actor's public keyId (to name the
 * signature) and `sign` delegates the RSA-SHA256 signing (Mention → oxy-api).
 */
export interface DeliveryKeys {
  getPublicKey(username: string): Promise<{ keyId: string; publicKeyPem: string }>;
  sign: HttpSignatureSigner;
}

/** A bounded, destroyable byte stream — the raw single-hop delivery response body. */
export interface DeliveryResponseStream extends AsyncIterable<Buffer | Uint8Array> {
  destroy(): void;
}

/** The result of one SSRF-safe single-hop delivery POST (redirects NOT followed). */
export interface DeliverSingleHopResult {
  response: DeliveryResponseStream;
  status: number;
}

/** Per-request options handed to the injected single-hop delivery transport. */
export interface DeliverSingleHopInit {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
  headersTimeoutMs: number;
}

/**
 * An SSRF-safe single-hop POST: validates + IP-pins the URL and returns the raw
 * response WITHOUT following redirects. Mention adapts its `@oxy.so/core/server`-
 * backed `fetchUpstreamSingleHop` into this shape.
 */
export type DeliverSingleHop = (
  url: string,
  init: DeliverSingleHopInit,
) => Promise<DeliverSingleHopResult>;

/** A durable-delivery job body (BullMQ + the fallback queue share this shape). */
export interface DeliveryQueueJob {
  activityJson: Record<string, unknown>;
  targetInbox: string;
  senderOxyUserId: string;
}

/**
 * The durable-delivery fallback (written when BullMQ is unavailable).
 *
 * App-supplied, like every other store in this package: the engine never names
 * a database. Mention backs it with Postgres; the method names below are kept
 * stable so the adapter shape stays stable for consumers.
 */
export interface DeliveryFallbackQueue {
  /** Insert one fallback delivery row (`queueDelivery`). */
  create(job: DeliveryQueueJob & { nextAttemptAt: Date }): Promise<unknown>;
  /** Insert many fallback delivery rows in one write (`deliverToFollowers`). */
  insertMany(jobs: Array<DeliveryQueueJob & { nextAttemptAt: Date }>): Promise<unknown>;
}

/** The delivery transport: BullMQ enqueue with a durable app-supplied fallback. */
export interface DeliveryTransport {
  /**
   * Enqueue one durable delivery. Resolves `false` when the queue is unavailable
   * (Redis not configured) so the engine falls back to {@link DeliveryFallbackQueue}.
   * May REJECT (the engine treats a rejection as `false` and falls back).
   */
  enqueueDelivery(job: DeliveryQueueJob): Promise<boolean>;
  fallbackQueue: DeliveryFallbackQueue;
}

/**
 * The delivery-relevant fields of a stored remote actor. `TActor` (the app's own
 * `FederatedActor` shape) extends this; the engine reads only these fields and
 * hands the FULL record back to `actorRefresh.refreshActorInBackground`.
 */
export interface DeliveryActorFields {
  _id?: unknown;
  uri: string;
  sharedInboxUrl?: string | null;
  inboxUrl?: string | null;
  manuallyApprovesFollowers?: boolean;
}

/** Bring-your-own-store: the AP actor cache stays in the app DB behind this adapter. */
export interface DeliveryActorStore<TActor extends DeliveryActorFields> {
  /** One cached actor by uri (`resolveActorInbox` / `sendFollow` / `sendUndoFollow` / `sendAccept`). */
  findActorByUri(uri: string): Promise<TActor | null>;
  /** Inbox fields for many actor uris (`deliverToFollowers`, step 2). */
  findActorInboxesByUris(
    uris: string[],
  ): Promise<Array<Pick<DeliveryActorFields, 'sharedInboxUrl' | 'inboxUrl'>>>;
}

/** Bring-your-own-store: the AP follow records stay in the app DB behind this adapter. */
export interface DeliveryFollowStore {
  /** Accepted inbound followers' remote actor uris (`deliverToFollowers`, step 1). */
  listAcceptedInboundFollowerActorUris(localOxyUserId: string): Promise<string[]>;
  /** Upsert an outbound pending follow with its activity id (`sendFollow`). */
  upsertOutboundPending(
    localOxyUserId: string,
    remoteActorUri: string,
    activityId: string,
  ): Promise<void>;
  /**
   * The outbound follow row for `(localOxyUserId, remoteActorUri)`, whatever its
   * status (`sendUndoFollow`, and a durable `sendFollow`).
   */
  findOutbound(
    localOxyUserId: string,
    remoteActorUri: string,
  ): Promise<{ _id: unknown; activityId?: string } | null>;
  /** Delete a follow row by id (`sendUndoFollow`, and a durable `sendFollow` that queued nothing). */
  deleteById(id: unknown): Promise<void>;
}

/** The actor-cache refresh the follow path uses when a target inbox is not yet known. */
export interface DeliveryActorRefresh<TActor extends DeliveryActorFields> {
  /** Fire-and-forget full-actor refresh (keeps a followee's inbox/profile current). */
  refreshActorInBackground(actorUri: string, existing?: TActor): void;
  /** Blocking actor fetch to resolve an inbox when none is cached (`queueFollowOnceActorKnown`). */
  fetchRemoteActor(actorUri: string): Promise<TActor | null>;
}

/** The consent gate — only `federateActorUpdate` gates outbound delivery on it. */
export interface DeliveryConsent {
  isSharingEnabled(oxyUserId: string): Promise<boolean>;
}

/** The Oxy profile fields the actor `Update` rebroadcast reads. */
export interface DeliveryActorProfile {
  name?: { displayName?: string | null } | null;
  bio?: string | null;
  avatar?: string | null;
  createdAt?: string | null;
  /**
   * Account-graph classification — decides the actor `type`. It MUST travel with
   * the rebroadcast: an `Update` carrying a different `type` from the one the GET
   * route serves is exactly the drift the shared builder exists to prevent, and
   * on a type change it is also the migration vehicle (a follower's instance
   * adopts the new type from this push rather than waiting out its own actor
   * staleness window).
   */
  kind?: AccountKind | null;
  /**
   * The aliases Oxy publishes for the account. Must travel with the `Update`
   * for the same reason `kind` does: the pushed actor and the fetched actor are
   * one document, and a follower's instance learns a new alias from this push.
   */
  alsoKnownAs?: readonly string[] | null;
}

/** Resolve a local username to its Oxy profile (for the `Update(Person)` rebroadcast). */
export interface DeliveryIdentity {
  resolveUserByUsername(username: string): Promise<DeliveryActorProfile | null>;
}

/** The app-owned profile banner (Mention: `UserSettings.profileHeaderImage`). */
export interface DeliveryProfile {
  getBanner(oxyUserId: string): Promise<string | null>;
}

/** The result shape of the injected SSRF pre-check for a durable inbox enqueue. */
export interface SafeUrlVerdict {
  ok: boolean;
  reason?: string;
}

/** Adapters + config a {@link DeliveryService} is built from. */
export interface DeliveryServiceConfig<TActor extends DeliveryActorFields> {
  /** Whether federation is enabled (gates `sendFollow`/`sendUndoFollow`/`federateActorUpdate`). */
  federationEnabled: boolean;
  /** User-Agent presented to remote inboxes. */
  userAgent: string;
  /** The AP content type (`application/activity+json`) used for delivery headers. */
  apContentType: string;
  /** Private-key custody + public keyId lookup. */
  keys: DeliveryKeys;
  /** Per-instance URL builders (actor URL for the follow/update activities). */
  urls: UrlBuilders;
  /** SSRF-safe single-hop delivery POST (does NOT follow redirects). */
  deliverSingleHop: DeliverSingleHop;
  /** SSRF pre-check for a durable inbox enqueue (never queue a delivery to an unsafe URL). */
  assertSafeInboxUrl(url: string): Promise<SafeUrlVerdict>;
  /**
   * Optional live policy check. False throws DeliveryAuthorizationDeniedError before
   * signing or enqueueing. A thrown authority error propagates unchanged so a
   * durable worker can retry it. Checked once per fanout, then again at delivery.
   * Never derive the sender from the activity actor URL or its signing key.
   */
  authorizeDelivery?(context: DeliveryAuthorizationContext): Promise<boolean>;
  /** BullMQ enqueue + the durable fallback queue. */
  transport: DeliveryTransport;
  /** The AP actor cache store. */
  store: DeliveryActorStore<TActor>;
  /** The AP follow-record store. */
  follows: DeliveryFollowStore;
  /** Actor-cache refresh for the follow path. */
  actorRefresh: DeliveryActorRefresh<TActor>;
  /** The fediverse-sharing consent gate (used by `federateActorUpdate` only). */
  consent: DeliveryConsent;
  /** Resolve a local username to its Oxy profile (`federateActorUpdate`). */
  identity: DeliveryIdentity;
  /** App-owned profile banner (`federateActorUpdate`). */
  profile: DeliveryProfile;
  /** The single local-actor builder (shared with the actor GET route). */
  buildLocalActorObject: LocalActorBuilder;
  /** Diagnostics sink. */
  logger: DeliveryLogger;
  /**
   * The app's per-instance domain policy (`DomainPolicy.isBlockedDomain`) — the
   * same predicate inbound dispatch and actor resolution use. Outbound delivery
   * must refuse blocked origins symmetrically: a domain blocked inbound must not
   * keep receiving Follow/Undo/Accept or follower fan-out via a cached inbox.
   */
  isBlockedDomain(host: string): boolean;
}

/**
 * Read a bounded prefix of a failed-delivery response body for the debug log,
 * within {@link DELIVERY_RESPONSE_PREVIEW_TIMEOUT_MS}: an inbox that stalls its
 * body after the headers costs the worker that long, not forever.
 */
async function readResponsePreview(response: DeliveryResponseStream): Promise<string> {
  const iterator = response[Symbol.asyncIterator]();
  try {
    const preview = await readBodyChunks(
      { read: () => iterator.next(), cancel: () => response.destroy() },
      {
        maxBytes: DELIVERY_RESPONSE_PREVIEW_MAX_BYTES,
        timeoutMs: DELIVERY_RESPONSE_PREVIEW_TIMEOUT_MS,
        overflow: 'truncate',
      },
    );
    return preview.toString('utf8');
  } catch {
    return '';
  } finally {
    response.destroy();
  }
}

/** The outbound delivery + follow-lifecycle service. */
export interface DeliveryService {
  /** Deliver an activity to one remote inbox, signed with the sender's key. */
  deliverActivity(
    activity: Record<string, unknown>,
    targetInbox: string,
    senderOxyUserId: string,
    senderUsername: string,
  ): Promise<boolean>;
  /** Queue one activity for durable delivery (BullMQ, fallback queue). */
  queueDelivery(
    activity: Record<string, unknown>,
    targetInbox: string,
    senderOxyUserId: string,
  ): Promise<void>;
  /** Resolve a remote actor's delivery inbox (shared preferred) from the store. */
  resolveActorInbox(actorUri: string | undefined): Promise<string | undefined>;
  /** Deliver to all accepted inbound followers plus `options.extraInboxes` (deduped by shared inbox). */
  deliverToFollowers(
    activity: Record<string, unknown>,
    senderOxyUserId: string,
    senderUsername: string,
    options?: { extraInboxes?: string[] },
  ): Promise<void>;
  /**
   * Send a Follow activity to a remote actor (records the outbound follow, delivers/queues).
   * By default the delivery runs in the background, so a request never waits on
   * the remote. `durable` hands it to the delivery queue BEFORE resolving
   * (resolving the actor's inbox first), for a caller that may exit right after or
   * that retries: it resolves only when a queue holds the Follow, and rejects when
   * it cannot be queued (no inbox, an inbox the safety check refuses, not
   * authorized, or neither queue taking it), leaving the follow row as it was. A
   * new follow's row is written before queueing, so its Accept always finds it,
   * and removed again if nothing is queued. An existing row is rewritten only
   * after queueing; an answer arriving between those two writes is overwritten.
   */
  sendFollow(
    localOxyUserId: string,
    localUsername: string,
    remoteActorUri: string,
    options?: { durable?: boolean },
  ): Promise<{ success: boolean; pending: boolean }>;
  /**
   * Remove the local follow and attempt Undo delivery. True means the local
   * relationship was removed, never that remote delivery succeeded; false means
   * there was nothing to remove (or the actor is unknown, and the row stays).
   *
   * By default the row is removed first and the Undo is delivered in the
   * background, so an interrupted process can lose it. `durable` hands the Undo to
   * the delivery queue BEFORE removing the row (resolving the actor's inbox first),
   * and rejects with the row untouched when it cannot be queued: not authorized,
   * no inbox, an inbox the safety check refuses, or neither queue taking it. The
   * caller retries, or removes the row itself. A blocked domain is policy, not a
   * failure: the row is removed and nothing is sent. Each durable Undo has its own
   * activity id, so a queue that dedupes by activity id never drops a later one.
   */
  sendUndoFollow(
    localOxyUserId: string,
    localUsername: string,
    remoteActorUri: string,
    options?: { durable?: boolean },
  ): Promise<boolean>;
  /** Send an Accept(Follow) back to a remote actor. */
  sendAccept(
    localOxyUserId: string,
    localUsername: string,
    followActivityId: string,
    remoteActorUri: string,
  ): Promise<void>;
  /** Send a Reject(Follow) back to a remote actor — the same envelope as the Accept. */
  sendReject(
    localOxyUserId: string,
    localUsername: string,
    followActivityId: string,
    remoteActorUri: string,
  ): Promise<void>;
  /** Rebroadcast the FULL actor document as an Update(Person) to remote followers. */
  federateActorUpdate(actorOxyUserId: string, username: string): Promise<void>;
  /**
   * Tell every remote follower the actor is gone: its `Delete` of itself
   * (`goneActor.ts`), one per (shared) inbox, signed with its own key. Needs the
   * accepted follower rows, so call it BEFORE deleting them. Asks no consent and
   * resolves no profile, since the account is already gone at its identity
   * provider; it needs only the handle and the key the handle addresses. Throws
   * when it cannot queue, so the caller's job retries.
   */
  federateActorDelete(actorOxyUserId: string, username: string): Promise<void>;
}

/** Build the outbound delivery + follow-lifecycle service from an app's adapters. */
export function createDeliveryService<TActor extends DeliveryActorFields>(
  config: DeliveryServiceConfig<TActor>,
): DeliveryService {
  const { logger, urls } = config;

  /** Lowercased host of an absolute URL, or null when unparseable (fails closed). */
  function urlHost(url: string): string | null {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
  }

  /** True when `url`'s host is missing or on the blocked-domain policy. */
  function isBlockedUrl(url: string): boolean {
    const host = urlHost(url);
    return host === null || config.isBlockedDomain(host);
  }

  async function authorizeDelivery(
    activity: Record<string, unknown>,
    senderAccountId: string,
  ): Promise<void> {
    if (
      config.authorizeDelivery &&
      !(await config.authorizeDelivery({ activity, senderAccountId }))
    ) {
      throw new DeliveryAuthorizationDeniedError();
    }
  }

  async function deliverActivity(
    activity: Record<string, unknown>,
    targetInbox: string,
    senderOxyUserId: string,
    senderUsername: string,
  ): Promise<boolean> {
    await authorizeDelivery(activity, senderOxyUserId);
    return deliverAuthorizedActivity(activity, targetInbox, senderUsername);
  }

  async function deliverAuthorizedActivity(
    activity: Record<string, unknown>,
    targetInbox: string,
    senderUsername: string,
  ): Promise<boolean> {
    if (isBlockedUrl(targetInbox)) {
      logger.warn(`[FedDeliver] refusing outbound delivery to blocked inbox ${targetInbox}`);
      return false;
    }
    try {
      const { keyId } = await config.keys.getPublicKey(senderUsername);
      const body = JSON.stringify(activity);
      const sigHeaders = await signRequest(config.keys.sign, keyId, 'POST', targetInbox, body);

      const allHeaders: Record<string, string> = {
        'Content-Type': config.apContentType,
        'Content-Length': String(Buffer.byteLength(body, 'utf-8')),
        'User-Agent': config.userAgent,
        Accept: config.apContentType,
        ...sigHeaders,
      };

      logger.debug(
        `[FedDeliver] POST ${targetInbox} body=${body} sig-headers=${sigHeaders.Signature?.match(/headers="([^"]+)"/)?.[1]}`,
      );

      const { response, status } = await config.deliverSingleHop(targetInbox, {
        method: 'POST',
        headers: allHeaders,
        body,
        signal: AbortSignal.timeout(DELIVER_ACTIVITY_TIMEOUT_MS),
        headersTimeoutMs: DELIVER_ACTIVITY_TIMEOUT_MS,
      });

      if ((status >= 200 && status < 300) || status === 202) {
        response.destroy();
        return true;
      }

      const responseBody = await readResponsePreview(response);
      logger.debug(
        `Activity delivery failed to ${targetInbox}: ${status} body=${responseBody.slice(0, 500)}`,
      );
      return false;
    } catch (err) {
      logger.debug(`Activity delivery error to ${targetInbox}:`, err);
      return false;
    }
  }

  async function queueDelivery(
    activity: Record<string, unknown>,
    targetInbox: string,
    senderOxyUserId: string,
  ): Promise<void> {
    await queueUnlessRefused(activity, targetInbox, senderOxyUserId);
  }

  /** {@link queueDelivery}, answering `false` when the inbox was refused and nothing queued. */
  async function queueUnlessRefused(
    activity: Record<string, unknown>,
    targetInbox: string,
    senderOxyUserId: string,
  ): Promise<boolean> {
    await authorizeDelivery(activity, senderOxyUserId);
    if (isBlockedUrl(targetInbox)) {
      logger.warn(`[FedDeliver] not queueing delivery to blocked inbox ${targetInbox}`);
      return false;
    }
    // Defense-in-depth: never enqueue a durable delivery to an unsafe inbox URL.
    // The per-send POST is already SSRF-pinned, but a blocked URL would otherwise
    // sit in the queue and be retried forever.
    const guard = await config.assertSafeInboxUrl(targetInbox);
    if (!guard.ok) {
      logger.warn(`[FedDeliver] not queueing unsafe inbox URL ${targetInbox}: ${guard.reason}`);
      return false;
    }

    const enqueued = await config.transport
      .enqueueDelivery({ activityJson: activity, targetInbox, senderOxyUserId })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(
          `[FedDeliver] enqueue failed for ${targetInbox}, falling back to the durable queue: ${message}`,
        );
        return false;
      });

    if (enqueued) return true;

    await config.transport.fallbackQueue.create({
      activityJson: activity,
      targetInbox,
      senderOxyUserId,
      nextAttemptAt: new Date(),
    });
    return true;
  }

  async function resolveActorInbox(actorUri: string | undefined): Promise<string | undefined> {
    if (!actorUri) return undefined;
    const actor = await config.store.findActorByUri(actorUri);
    if (!actor) return undefined;
    return actor.sharedInboxUrl ?? actor.inboxUrl ?? undefined;
  }

  async function deliverToFollowers(
    activity: Record<string, unknown>,
    senderOxyUserId: string,
    senderUsername: string,
    options: { extraInboxes?: string[] } = {},
  ): Promise<void> {
    await authorizeDelivery(activity, senderOxyUserId);
    const actorUris = await config.follows.listAcceptedInboundFollowerActorUris(senderOxyUserId);
    const actors = actorUris.length > 0 ? await config.store.findActorInboxesByUris(actorUris) : [];

    // Group by shared inbox to avoid duplicate deliveries. Follower inboxes
    // first, then the explicit targets — the shared `seen` set dedupes an
    // explicit inbox that an instance already receives as a follower.
    const seen = new Set<string>();
    const inboxes: string[] = [];
    for (const actor of actors) {
      const inbox = actor.sharedInboxUrl || actor.inboxUrl;
      if (inbox && !seen.has(inbox)) {
        seen.add(inbox);
        inboxes.push(inbox);
      }
    }
    for (const inbox of options.extraInboxes ?? []) {
      if (inbox && !seen.has(inbox)) {
        seen.add(inbox);
        inboxes.push(inbox);
      }
    }
    if (inboxes.length === 0) return;

    // Durable path: enqueue one BullMQ delivery per shared inbox (deduped per
    // inbox + activity id). When the queue is unavailable fall back to a single
    // batch insert into the durable queue for the inboxes that were not enqueued.
    const now = new Date();
    const durableFallback: Array<DeliveryQueueJob & { nextAttemptAt: Date }> = [];

    for (const inbox of inboxes) {
      if (isBlockedUrl(inbox)) {
        logger.warn(`[FedDeliver] not queueing delivery to blocked inbox ${inbox}`);
        continue;
      }
      const guard = await config.assertSafeInboxUrl(inbox);
      if (!guard.ok) {
        logger.warn(`[FedDeliver] not queueing unsafe inbox URL ${inbox}: ${guard.reason}`);
        continue;
      }

      const enqueued = await config.transport
        .enqueueDelivery({ activityJson: activity, targetInbox: inbox, senderOxyUserId })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          logger.warn(
            `[FedDeliver] follower enqueue failed for ${inbox}, falling back to the durable queue: ${message}`,
          );
          return false;
        });

      if (!enqueued) {
        durableFallback.push({
          activityJson: activity,
          targetInbox: inbox,
          senderOxyUserId,
          nextAttemptAt: now,
        });
      }
    }

    if (durableFallback.length > 0) {
      await config.transport.fallbackQueue.insertMany(durableFallback);
    }
  }

  /**
   * Resolve the target actor's inbox in the background and queue the Follow
   * activity for delivery once known. Fire-and-forget: returns synchronously and
   * never blocks the caller on remote I/O.
   */
  function queueFollowOnceActorKnown(
    activity: Record<string, unknown>,
    canonicalUri: string,
    localOxyUserId: string,
    remoteActorUri: string,
  ): void {
    void (async () => {
      try {
        let actor = await config.store.findActorByUri(canonicalUri);
        if (!actor?.inboxUrl) {
          actor = await config.actorRefresh.fetchRemoteActor(remoteActorUri);
        }
        const inbox = actor?.sharedInboxUrl ?? actor?.inboxUrl;
        if (inbox && !isBlockedUrl(inbox) && !isBlockedUrl(remoteActorUri)) {
          await queueDelivery(activity, inbox, localOxyUserId);
        } else {
          logger.warn(`[FedSync] could not resolve inbox to deliver Follow to ${remoteActorUri}`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(
          `[FedSync] deferred follow delivery setup failed for ${remoteActorUri}: ${message}`,
        );
      }
    })();
  }

  /**
   * The `durable` half of `sendFollow`: the row says pending only when a queue holds
   * the Follow.
   *
   * With no row yet, it is written FIRST: the queue may deliver at once, and an
   * Accept that found no row would be lost. If nothing is queued the row just
   * written is removed. An existing row cannot be put back through the adapter, so
   * it is rewritten only AFTER queueing, and stays as it was when nothing is.
   */
  async function queueAndRecordFollow(
    activity: Record<string, unknown>,
    activityId: string,
    inbox: string,
    localOxyUserId: string,
    remoteActorUri: string,
  ): Promise<void> {
    const record = () =>
      config.follows.upsertOutboundPending(localOxyUserId, remoteActorUri, activityId);
    const queue = async () => {
      if (!(await queueUnlessRefused(activity, inbox, localOxyUserId))) {
        throw new Error(`The Follow to ${remoteActorUri} could not be queued: inbox refused`);
      }
    };

    if (await config.follows.findOutbound(localOxyUserId, remoteActorUri)) {
      await queue();
      await record();
      return;
    }

    await record();
    try {
      await queue();
    } catch (error) {
      try {
        const written = await config.follows.findOutbound(localOxyUserId, remoteActorUri);
        if (written) await config.follows.deleteById(written._id);
      } catch (cleanupError) {
        logger.error(
          `[FedDeliver] could not remove the follow row for an unqueued Follow to ${remoteActorUri}`,
          cleanupError,
        );
      }
      throw error;
    }
  }

  async function sendFollow(
    localOxyUserId: string,
    localUsername: string,
    remoteActorUri: string,
    options: { durable?: boolean } = {},
  ): Promise<{ success: boolean; pending: boolean }> {
    if (!config.federationEnabled) return { success: false, pending: false };
    if (isBlockedUrl(remoteActorUri)) {
      logger.warn(`[FedDeliver] refusing outbound Follow to blocked origin ${remoteActorUri}`);
      return { success: false, pending: false };
    }

    // Never block the follow request on a remote actor fetch. Use whatever is
    // cached; if the actor is unknown locally we still record the follow and
    // queue the Follow activity, then refresh the actor in the background.
    const cached = await config.store.findActorByUri(remoteActorUri);

    const canonicalUri = cached?.uri ?? remoteActorUri;
    const localActorUri = urls.actor(localUsername);
    // Use the actor _id when known, otherwise a stable hash of the URI so the
    // activity ID is deterministic across retries before the actor is cached.
    const activityIdSuffix = cached?._id ? String(cached._id) : encodeURIComponent(canonicalUri);
    const activityId = `${localActorUri}/follows/${activityIdSuffix}`;

    const activity: Record<string, unknown> = {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: activityId,
      type: 'Follow',
      actor: localActorUri,
      object: canonicalUri,
    };

    // Refuse before committing an outbound follow or reporting success.
    await authorizeDelivery(activity, localOxyUserId);

    if (options.durable) {
      // The caller may exit as soon as this resolves, so nothing is left to the
      // background: the inbox is resolved now, and the Follow is in the delivery
      // queue (whose worker retries it) before the follow is reported.
      const actor =
        cached?.sharedInboxUrl || cached?.inboxUrl
          ? cached
          : await config.actorRefresh.fetchRemoteActor(remoteActorUri);
      const inbox = actor?.sharedInboxUrl ?? actor?.inboxUrl;
      if (!inbox || isBlockedUrl(inbox)) {
        throw new Error(`No inbox to deliver the Follow to ${remoteActorUri}`);
      }
      await queueAndRecordFollow(activity, activityId, inbox, localOxyUserId, canonicalUri);
      return { success: true, pending: actor?.manuallyApprovesFollowers ?? false };
    }

    // A refused follow must not start remote actor discovery either.
    config.actorRefresh.refreshActorInBackground(remoteActorUri, cached ?? undefined);
    await config.follows.upsertOutboundPending(localOxyUserId, canonicalUri, activityId);

    // If we know the inbox, attempt delivery in the background; otherwise queue
    // for the delivery worker, which resolves the inbox once the actor lands.
    const targetInbox = cached?.sharedInboxUrl ?? cached?.inboxUrl;
    if (targetInbox && !isBlockedUrl(targetInbox)) {
      void deliverAuthorizedActivity(activity, targetInbox, localUsername)
        .then((delivered) => {
          if (!delivered) return queueDelivery(activity, targetInbox, localOxyUserId);
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          logger.warn(
            `[FedSync] background follow delivery failed for ${canonicalUri}: ${message}`,
          );
        });
    } else {
      // No cached inbox yet — resolve the actor's inbox in the background and
      // queue the Follow for delivery once known. Reports success optimistically;
      // the delivery worker retries the queued delivery. Never blocks the caller.
      queueFollowOnceActorKnown(activity, canonicalUri, localOxyUserId, remoteActorUri);
    }

    return { success: true, pending: cached?.manuallyApprovesFollowers ?? false };
  }

  function buildUndoFollow(
    activityId: string,
    localActorUri: string,
    followActivityId: string | undefined,
    remoteActorUri: string,
  ): Record<string, unknown> {
    return {
      '@context': AP_CONTEXT,
      id: activityId,
      type: 'Undo',
      actor: localActorUri,
      object: {
        id: followActivityId,
        type: 'Follow',
        actor: localActorUri,
        object: remoteActorUri,
      },
    };
  }

  /** The `durable` half of `sendUndoFollow`: the row goes only once the Undo is queued. */
  async function queueUndoFollow(
    follow: { _id: unknown; activityId?: string },
    localOxyUserId: string,
    localUsername: string,
    remoteActorUri: string,
  ): Promise<boolean> {
    const removeWithoutSending = async (): Promise<boolean> => {
      logger.warn(
        `[FedDeliver] skipping Undo(Follow) delivery to blocked origin ${remoteActorUri}`,
      );
      await config.follows.deleteById(follow._id);
      return true;
    };
    if (isBlockedUrl(remoteActorUri)) return removeWithoutSending();

    const cached = await config.store.findActorByUri(remoteActorUri);
    const localActorUri = urls.actor(localUsername);
    const suffix = cached?._id ? String(cached._id) : encodeURIComponent(remoteActorUri);
    const activity = buildUndoFollow(
      `${localActorUri}/follows/${suffix}/undo/${randomUUID()}`,
      localActorUri,
      follow.activityId,
      remoteActorUri,
    );

    // A refused Undo must not start remote actor discovery either.
    await authorizeDelivery(activity, localOxyUserId);

    const actor =
      cached?.sharedInboxUrl || cached?.inboxUrl
        ? cached
        : await config.actorRefresh.fetchRemoteActor(remoteActorUri);
    const inbox = actor?.sharedInboxUrl ?? actor?.inboxUrl;
    if (!inbox) throw new Error(`No inbox to deliver the Undo(Follow) to ${remoteActorUri}`);
    if (isBlockedUrl(inbox)) return removeWithoutSending();

    if (!(await queueUnlessRefused(activity, inbox, localOxyUserId))) {
      throw new Error(`The Undo(Follow) to ${remoteActorUri} could not be queued: inbox refused`);
    }
    await config.follows.deleteById(follow._id);
    return true;
  }

  async function sendUndoFollow(
    localOxyUserId: string,
    localUsername: string,
    remoteActorUri: string,
    options: { durable?: boolean } = {},
  ): Promise<boolean> {
    if (!config.federationEnabled) return false;

    const follow = await config.follows.findOutbound(localOxyUserId, remoteActorUri);
    if (!follow) return false;

    if (options.durable) {
      return queueUndoFollow(follow, localOxyUserId, localUsername, remoteActorUri);
    }

    const actor = await config.store.findActorByUri(remoteActorUri);
    if (!actor) return false;

    const localActorUri = urls.actor(localUsername);

    const activity = buildUndoFollow(
      `${localActorUri}/follows/${actor._id}/undo`,
      localActorUri,
      follow.activityId,
      remoteActorUri,
    );

    // Remove the local follow immediately so the unfollow reflects in the UI,
    // then deliver the Undo in the background — never block the request on the
    // remote POST.
    await config.follows.deleteById(follow._id);

    // `inboxUrl` is schema-optional (atproto actors have none); an AP actor we
    // are sending Undo(Follow) to always has one. When neither inbox is known the
    // local follow is already removed — just skip the outbound delivery.
    const targetInbox = actor.sharedInboxUrl ?? actor.inboxUrl;
    if (targetInbox && !isBlockedUrl(targetInbox) && !isBlockedUrl(remoteActorUri)) {
      void deliverActivity(activity, targetInbox, localOxyUserId, localUsername)
        .then((delivered) => {
          if (!delivered) return queueDelivery(activity, targetInbox, localOxyUserId);
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          logger.warn(
            `[FedSync] background undo-follow delivery failed for ${remoteActorUri}: ${message}`,
          );
        });
    } else if (targetInbox) {
      logger.warn(
        `[FedDeliver] skipping Undo(Follow) delivery to blocked origin ${remoteActorUri}`,
      );
    }

    return true;
  }

  /** Answer a remote Follow: `Accept` or `Reject`, one envelope for both. */
  async function sendFollowResponse(
    type: 'Accept' | 'Reject',
    localOxyUserId: string,
    localUsername: string,
    followActivityId: string,
    remoteActorUri: string,
  ): Promise<void> {
    const actor = await config.store.findActorByUri(remoteActorUri);
    if (!actor) return;
    // `inboxUrl` is schema-optional (atproto actors have none); an AP actor we
    // are answering always has one. When neither inbox is known, skip the
    // outbound delivery.
    const targetInbox = actor.sharedInboxUrl ?? actor.inboxUrl;
    if (!targetInbox) {
      logger.warn(`[FedSync] cannot send ${type}(Follow) to ${remoteActorUri}: actor has no inbox`);
      return;
    }
    if (isBlockedUrl(targetInbox) || isBlockedUrl(remoteActorUri)) {
      logger.warn(
        `[FedDeliver] refusing ${type}(Follow) delivery to blocked origin ${remoteActorUri}`,
      );
      return;
    }

    const localActorUri = urls.actor(localUsername);

    const activity: Record<string, unknown> = {
      '@context': AP_CONTEXT,
      id: `${localActorUri}/${type === 'Accept' ? 'accepts' : 'rejects'}/${Date.now()}`,
      type,
      actor: localActorUri,
      object: {
        id: followActivityId,
        type: 'Follow',
        actor: remoteActorUri,
        object: localActorUri,
      },
    };

    const delivered = await deliverActivity(activity, targetInbox, localOxyUserId, localUsername);
    if (!delivered) {
      await queueDelivery(activity, targetInbox, localOxyUserId);
    }
  }

  function sendAccept(
    localOxyUserId: string,
    localUsername: string,
    followActivityId: string,
    remoteActorUri: string,
  ): Promise<void> {
    return sendFollowResponse(
      'Accept',
      localOxyUserId,
      localUsername,
      followActivityId,
      remoteActorUri,
    );
  }

  function sendReject(
    localOxyUserId: string,
    localUsername: string,
    followActivityId: string,
    remoteActorUri: string,
  ): Promise<void> {
    return sendFollowResponse(
      'Reject',
      localOxyUserId,
      localUsername,
      followActivityId,
      remoteActorUri,
    );
  }

  async function federateActorUpdate(actorOxyUserId: string, username: string): Promise<void> {
    if (!config.federationEnabled) return;
    if (!(await config.consent.isSharingEnabled(actorOxyUserId))) return;

    try {
      const user = await config.identity.resolveUserByUsername(username);
      if (!user) {
        logger.warn(
          `[FedDeliver] cannot federate actor update for ${username}: user not resolvable`,
        );
        return;
      }

      const publicKey = await config.keys.getPublicKey(username);
      const profileHeaderImage = await config.profile.getBanner(actorOxyUserId);

      // Canonical display name is owned by the Oxy API; fall back to the handle
      // when absent (never recompose from name parts).
      const displayName = user.name?.displayName || username;

      const actorObject = config.buildLocalActorObject({
        username,
        displayName,
        kind: user.kind,
        bio: user.bio,
        avatar: user.avatar,
        profileHeaderImage,
        publicKey,
        createdAt: user.createdAt,
        alsoKnownAs: user.alsoKnownAs,
      });

      const actor = urls.actor(username);
      const now = new Date();
      const activity: Record<string, unknown> = {
        '@context': AP_CONTEXT,
        id: `${actor}#updates/${now.getTime()}`,
        type: 'Update',
        actor,
        updated: now.toISOString(),
        to: [AP_PUBLIC],
        cc: [`${actor}/followers`],
        object: actorObject,
      };

      await deliverToFollowers(activity, actorOxyUserId, username);
    } catch (err) {
      logger.error('Failed to federate actor update:', err);
    }
  }

  async function federateActorDelete(actorOxyUserId: string, username: string): Promise<void> {
    if (!config.federationEnabled) return;
    await deliverToFollowers(
      buildActorDeleteActivity(urls.actor(username)),
      actorOxyUserId,
      username,
    );
  }

  return {
    deliverActivity,
    queueDelivery,
    resolveActorInbox,
    deliverToFollowers,
    sendFollow,
    sendUndoFollow,
    sendAccept,
    sendReject,
    federateActorUpdate,
    federateActorDelete,
  };
}
